import {
  GraphQLID,
  GraphQLInt,
  GraphQLList,
  GraphQLNonNull,
  GraphQLObjectType,
  type GraphQLOutputType,
  GraphQLSchema,
  GraphQLString,
  parse,
} from 'graphql';
import { createYoga, type Plugin } from 'graphql-yoga';
import { describe, expect, it } from 'vitest';
import {
  complexityLimitPlugin,
  depthLimitPlugin,
  disableIntrospectionPlugin,
  estimateCost,
  persistedOperationsPlugin,
  tokenLimitPlugin,
} from '../src/limits.js';

const list = (type: GraphQLOutputType) =>
  new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(type)));

/** Leaf fields only: a list of these cannot fan out. */
const tagType = new GraphQLObjectType({
  name: 'Tag',
  fields: { name: { type: GraphQLString }, slug: { type: GraphQLString } },
});

const nodeType: GraphQLObjectType = new GraphQLObjectType({
  name: 'Node',
  fields: () => ({
    id: { type: GraphQLID },
    name: { type: GraphQLString },
    children: { type: list(nodeType), args: { limit: { type: GraphQLInt } } },
    parent: { type: nodeType },
    /** A list without `limit` or size: the default list size. */
    related: { type: list(nodeType) },
    tags: { type: list(tagType) },
    /** Sized by the schema: at most three. */
    few: { type: list(nodeType), extensions: { listSize: 3 } },
  }),
});

const pageType = new GraphQLObjectType({
  name: 'Page',
  fields: {
    total: { type: new GraphQLNonNull(GraphQLInt) },
    /** Sized by the `limit` of the field that returns the page. */
    items: { type: list(nodeType), extensions: { listSize: 1 } },
  },
});

const schema = new GraphQLSchema({
  query: new GraphQLObjectType({
    name: 'Query',
    fields: {
      node: { type: nodeType },
      contentsPage: { type: new GraphQLNonNull(pageType), args: { limit: { type: GraphQLInt } } },
    },
  }),
});

const node = (): Record<string, unknown> => ({
  id: '1',
  name: 'n',
  children: [],
  parent: null,
  related: [],
  tags: [],
  few: [],
});

const rootValue = {
  node,
  contentsPage: () => ({ total: 1, items: [node()] }),
};

/** Serves `rootValue` as the resolvers of the schema. */
const withRoot: Plugin = {
  onExecute: ({ args }) => {
    args.rootValue = rootValue;
  },
};

interface Body {
  data?: Record<string, unknown> | null;
  errors?: { message: string; extensions?: Record<string, unknown> }[];
}

const serve = (plugins: Plugin[]) => {
  const yoga = createYoga({
    schema,
    plugins: [...plugins, withRoot],
    logging: false,
    graphiql: false,
    maskedErrors: false,
  });
  return async (payload: Record<string, unknown>): Promise<Body> => {
    const response = await yoga.fetch('http://graphql.test/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return (await response.json()) as Body;
  };
};

const code = (body: Body) => body.errors?.[0]?.extensions?.code;
const key = (body: Body) => body.errors?.[0]?.extensions?.key;

describe('depthLimitPlugin', () => {
  // Depth counts fields with a selection set; leaves add none.
  const run = serve([depthLimitPlugin(2)]);

  it('allows a query at the limit and rejects one past it', async () => {
    expect((await run({ query: '{ node { parent { id } } }' })).errors).toBeUndefined();
    const body = await run({ query: '{ node { parent { parent { id } } } }' });
    expect(body.errors?.[0]?.extensions).toMatchObject({
      code: 'QUERY_TOO_DEEP',
      key: 'graphql.query.tooDeep',
      kind: 'bad_request',
      status: 400,
      maxDepth: 2,
      details: [{ key: 'graphql.query.tooDeep', params: { maxDepth: 2 } }],
    });
  });

  it('counts depth through fragment spreads and inline fragments', async () => {
    const spread = await run({
      query:
        'query { node { ...P } } fragment P on Node { parent { ... on Node { parent { id } } } }',
    });
    expect(code(spread)).toBe('QUERY_TOO_DEEP');
  });

  it('rejects a cyclic fragment instead of recursing', async () => {
    const body = await run({
      query: '{ node { ...A } } fragment A on Node { parent { ...B } } fragment B on Node { ...A }',
    });
    expect(body.errors?.map((error) => error.extensions?.code)).toContain('QUERY_TOO_DEEP');
  });

  it('checks every operation in a document', async () => {
    const body = await run({
      query: 'query A { node { id } } query B { node { parent { parent { id } } } }',
      operationName: 'A',
    });
    expect(code(body)).toBe('QUERY_TOO_DEEP');
  });
});

describe('complexityLimitPlugin', () => {
  // `defaultListSize` 10: a list without a literal limit counts ten times.
  const run = serve([complexityLimitPlugin(50, 10)]);

  it('multiplies a subtree by a literal limit', async () => {
    // 1 + 5 * (1 + 2) = 16
    const ok = await run({ query: '{ contentsPage(limit: 5) { items { id name } } }' });
    expect(ok.errors).toBeUndefined();
    // 1 + 30 * (1 + 2) = 91
    const body = await run({ query: '{ contentsPage(limit: 30) { items { id name } } }' });
    expect(body.errors?.[0]?.extensions).toMatchObject({
      code: 'QUERY_TOO_COMPLEX',
      key: 'graphql.query.tooComplex',
      kind: 'bad_request',
      status: 400,
      maxComplexity: 50,
      details: [{ key: 'graphql.query.tooComplex', params: { maxComplexity: 50 } }],
    });
    expect(body.errors?.[0]?.message).toMatch(/maximum complexity of 50 \(estimated 91\)/);
  });

  it('treats a known list field without a limit as the default list size', async () => {
    // 1 + 10 * (1 + 1 + 10 * 1) = 121
    const body = await run({ query: '{ contentsPage { items { children { id } } } }' });
    expect(code(body)).toBe('QUERY_TOO_COMPLEX');
  });

  it('prices a contentsPage by its limit once, not again for its items', async () => {
    // 1 + 20 * (1 + 1) = 41; sizing `items` again would be 1 + 20 * (1 + 10) = 221.
    const ok = await run({ query: '{ contentsPage(limit: 20) { items { id } } }' });
    expect(ok.errors).toBeUndefined();
  });

  it('counts fragments and prices a cyclic one as unbounded', async () => {
    const spread = await run({
      query:
        '{ contentsPage(limit: 20) { items { ...F } } } fragment F on Node { id name parent { id } }',
    });
    expect(code(spread)).toBe('QUERY_TOO_COMPLEX');
    // Validation refuses the cycle before execution; the estimate alone does not recurse.
    const cyclic = parse(
      '{ node { ...A } } fragment A on Node { ...B } fragment B on Node { ...A }',
    );
    expect(estimateCost(schema, cyclic).cost).toBe(Number.POSITIVE_INFINITY);
    expect(
      (await run({ query: '{ node { ...A } } fragment A on Node { ...A }' })).errors,
    ).toHaveLength(1);
  });
});

describe('SEC-M5 complexity from the schema', () => {
  // `defaultListSize` 10: a list without a limit or size counts ten times.
  const run = serve([complexityLimitPlugin(50, 10)]);

  it('multiplies every list by its schema type, whatever its name', async () => {
    // `node` 1 + (1 + 10 * (1 + 10 * 1)) = 112
    const body = await run({ query: '{ node { related { related { id } } } }' });
    expect(code(body)).toBe('QUERY_TOO_COMPLEX');
    expect(body.errors?.[0]?.message).toMatch(/estimated 112\)/);
  });

  it('takes the size the schema gives a list', async () => {
    // 1 + (1 + 3 * (1 + 3 * 2)) = 23
    const sized = await run({ query: '{ node { few { few { id name } } } }' });
    expect(sized.errors).toBeUndefined();
    expect(estimateCost(schema, parse('{ node { few { few { id name } } } }')).cost).toBe(23);
  });

  it('does not multiply a list whose items have only leaf fields', async () => {
    // 1 + (1 + 2) = 4, a root field costs ten
    expect(estimateCost(schema, parse('{ node { tags { name slug } } }')).cost).toBe(10);
  });

  it('prices a variable limit by the value sent, or its default', async () => {
    const query = 'query($n: Int) { contentsPage(limit: $n) { items { id } } }';
    // 1 + 30 * (1 + 1) = 61
    expect(code(await run({ query, variables: { n: 30 } }))).toBe('QUERY_TOO_COMPLEX');
    expect((await run({ query, variables: { n: 5 } })).errors).toBeUndefined();
    const defaulted = 'query($n: Int = 30) { contentsPage(limit: $n) { items { id } } }';
    expect(code(await run({ query: defaulted }))).toBe('QUERY_TOO_COMPLEX');
    // No value and no default: the default list size, 1 + 10 * 2 = 21.
    expect((await run({ query })).errors).toBeUndefined();
  });

  it('charges each root field at least ten, so aliases cannot repeat one for free', async () => {
    const roots = Array.from({ length: 6 }, (_, i) => `n${i}: node { id }`).join(' ');
    const body = await run({ query: `{ ${roots} }` });
    expect(body.errors?.[0]?.message).toMatch(/estimated 60\)/);
  });

  it('refuses more than twenty root fields, also through fragments', async () => {
    const wide = serve([complexityLimitPlugin(5000)]);
    const fields = (n: number) =>
      Array.from({ length: n }, (_, i) => `n${i}: __typename`).join(' ');
    expect((await wide({ query: `{ ${fields(20)} }` })).errors).toBeUndefined();
    const body = await wide({ query: `{ ${fields(21)} }` });
    expect(body.errors?.[0]?.extensions).toMatchObject({
      code: 'TOO_MANY_ROOT_FIELDS',
      key: 'graphql.query.tooManyRootFields',
      maxRootFields: 20,
    });
    const spread = await wide({
      query: `{ ...Wide extra: __typename } fragment Wide on Query { ${fields(20)} }`,
    });
    expect(code(spread)).toBe('TOO_MANY_ROOT_FIELDS');
  });
  it('answers a refusal like a validation error, by what the client accepts', async () => {
    const yoga = createYoga({ schema, plugins: [complexityLimitPlugin(5)], logging: false });
    const statuses: Record<string, number> = {};
    for (const accept of ['application/json', 'application/graphql-response+json']) {
      const response = await yoga.fetch('http://graphql.test/graphql', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept },
        body: JSON.stringify({ query: '{ node { related { id } } }' }),
      });
      statuses[accept] = response.status;
      const body = (await response.json()) as Body;
      expect(code(body)).toBe('QUERY_TOO_COMPLEX');
      expect(body.errors?.[0]?.extensions?.http).toBeUndefined();
    }
    expect(statuses).toEqual({
      'application/json': 200,
      'application/graphql-response+json': 400,
    });
  });
});

describe('SEC-P0-2 fragment chains', () => {
  // Every fragment spreads the next one twice, so walking each spread again costs 2^n.
  const chain = (n: number, body: (next: string) => string) => {
    const parts = ['query { node { ...F0 } }'];
    for (let i = 0; i < n; i++) parts.push(`fragment F${i} on Node { ${body(`F${i + 1}`)} }`);
    parts.push(`fragment F${n} on Node { id }`);
    return parts.join('\n');
  };
  const run = serve([depthLimitPlugin(12), complexityLimitPlugin(5000)]);
  // Far above the few milliseconds it takes, far below the hours the old walk needed at n = 30;
  // generous because the full gate runs many suites at once.
  const BUDGET_MS = 500;

  it('rejects a doubling chain by its cost, without walking it 2^n times', async () => {
    const started = performance.now();
    const body = await run({ query: chain(30, (next) => `id ...${next} ...${next}`) });
    expect(performance.now() - started).toBeLessThan(BUDGET_MS);
    expect(code(body)).toBe('QUERY_TOO_COMPLEX');
  });

  it('rejects a nesting chain by its depth, without walking it 2^n times', async () => {
    const started = performance.now();
    const body = await run({
      query: chain(30, (next) => `parent { ...${next} } children(limit: 1) { ...${next} }`),
    });
    expect(performance.now() - started).toBeLessThan(BUDGET_MS);
    expect(body.errors?.map((error) => error.extensions?.code)).toContain('QUERY_TOO_DEEP');
  });

  it('still prices a fragment spread in several places at each place', async () => {
    const limited = serve([complexityLimitPlugin(50, 10)]);
    // F costs 4 (`parent { id }` is two); `node` 1 + 4 but ten as a root field, the page
    // 1 + 20 * (1 + 4): 111.
    const body = await limited({
      query:
        '{ node { ...F } contentsPage(limit: 20) { items { ...F } } } fragment F on Node { id name parent { id } }',
    });
    expect(body.errors?.[0]?.message).toMatch(/estimated 111\)/);
  });

  it('refuses a document with more selections than it checks', async () => {
    const fields = Array.from({ length: 10_001 }, (_, i) => `a${i}: id`).join(' ');
    const body = await serve([depthLimitPlugin(12)])({ query: `{ node { ${fields} } }` });
    expect(body.errors?.[0]?.extensions).toMatchObject({
      code: 'QUERY_TOO_LARGE',
      key: 'graphql.query.tooLarge',
    });
  });
});

describe('SEC-P0-2 tokenLimitPlugin', () => {
  const run = serve([tokenLimitPlugin(50)]);

  it('stops parsing a document past the token limit', async () => {
    expect((await run({ query: '{ node { id name } }' })).errors).toBeUndefined();
    const fields = Array.from({ length: 60 }, (_, i) => `a${i}: id`).join(' ');
    const body = await run({ query: `{ node { ${fields} } }` });
    // graphql-js words it "more that 50 tokens".
    expect(body.errors?.[0]?.message).toMatch(/Document contains more th\w+ 50 tokens/);
  });
});

describe('disableIntrospectionPlugin', () => {
  const run = serve([disableIntrospectionPlugin()]);

  it('refuses __schema and __type but not ordinary fields', async () => {
    const schemaBody = await run({ query: '{ __schema { queryType { name } } }' });
    expect(schemaBody.errors?.[0]?.extensions).toMatchObject({
      code: 'INTROSPECTION_DISABLED',
      key: 'graphql.introspection.disabled',
      kind: 'bad_request',
      status: 400,
    });
    expect(key(await run({ query: '{ __type(name: "Node") { name } }' }))).toBe(
      'graphql.introspection.disabled',
    );
    expect((await run({ query: '{ node { id __typename } }' })).errors).toBeUndefined();
  });
});

describe('persistedOperationsPlugin', () => {
  const manifest = { abc: '{ node { id } }' };

  it('runs a manifest query by documentId or persistedQuery hash', async () => {
    const run = serve([persistedOperationsPlugin({ manifest })]);
    expect(await run({ extensions: { documentId: 'abc' } })).toEqual({
      data: { node: { id: '1' } },
    });
    expect(
      await run({ extensions: { persistedQuery: { version: 1, sha256Hash: 'abc' } } }),
    ).toEqual({ data: { node: { id: '1' } } });
  });

  it('rejects raw query text and unknown hashes by default', async () => {
    const unknown: (string | null)[] = [];
    const run = serve([
      persistedOperationsPlugin({ manifest, onUnknown: (hash) => unknown.push(hash) }),
    ]);
    expect((await run({ query: '{ node { id } }' })).errors?.[0]?.extensions).toMatchObject({
      code: 'PERSISTED_QUERY_REQUIRED',
      key: 'graphql.persisted.required',
      kind: 'bad_request',
      status: 400,
    });
    const unknownBody = await run({ extensions: { documentId: 'nope' } });
    expect(code(unknownBody)).toBe('PERSISTED_QUERY_NOT_FOUND');
    expect(key(unknownBody)).toBe('graphql.persisted.notFound');
    expect(unknown).toEqual(['nope']);
  });

  it('answers 400 whatever the client accepts', async () => {
    const yoga = createYoga({ schema, plugins: [persistedOperationsPlugin({ manifest })] });
    for (const accept of ['application/json', 'application/graphql-response+json']) {
      const response = await yoga.fetch('http://graphql.test/graphql', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept },
        body: JSON.stringify({ query: '{ node { id } }' }),
      });
      expect(response.status).toBe(400);
    }
  });

  it('lets raw queries and unknown hashes through when not rejecting, still reporting them', async () => {
    const unknown: (string | null)[] = [];
    const run = serve([
      persistedOperationsPlugin({
        manifest,
        rejectUnknown: false,
        onUnknown: (hash) => unknown.push(hash),
      }),
    ]);
    expect((await run({ query: '{ node { name } }' })).data).toEqual({ node: { name: 'n' } });
    const fallback = await run({
      query: '{ node { name } }',
      extensions: { documentId: 'stale' },
    });
    expect(fallback.data).toEqual({ node: { name: 'n' } });
    expect(unknown).toEqual(['stale']);
  });
});
