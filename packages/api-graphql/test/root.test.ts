import { Manablox } from '@manablox/core/node';
import { builtinFieldTypes } from '@manablox/fields';
import { type GraphQLSchema, graphql } from 'graphql';
import { beforeAll, describe, expect, it } from 'vitest';
import type { GraphQLContext } from '../src/context.js';
import { buildSchema } from '../src/schema.js';

const CTX_SPACE = 'aaaaaaaa-1111-4111-8111-111111111111';
const ARG_SPACE = 'bbbbbbbb-2222-4222-8222-222222222222';

let manablox: Manablox;
let open: GraphQLSchema;
let pinned: GraphQLSchema;

beforeAll(async () => {
  manablox = new Manablox({
    database: { url: 'postgres://unused' },
    auth: { secret: 'test' },
    fieldTypes: builtinFieldTypes,
    logLevel: 'silent',
    contentTypes: [{ name: 'page', fields: [{ name: 'body', type: 'string' }] }],
  });
  await manablox.init();
  open = buildSchema(manablox);
  pinned = buildSchema(manablox, { pinnedSpace: true });
});

/** A context whose reader records each list call and answers with a fixed total. */
const context = (spaceId: string | null, anySpace = false) => {
  const calls: { spaceId: string; args: Record<string, unknown> }[] = [];
  const reader = {
    list: async (space: string, args: Record<string, unknown>) => {
      calls.push({ spaceId: space, args });
      return { items: [], total: 42, limit: Number(args.limit), offset: Number(args.offset) };
    },
  };
  return { calls, value: { spaceId, anySpace, reader } as unknown as GraphQLContext };
};

const run = (schema: GraphQLSchema, source: string, contextValue: GraphQLContext) =>
  graphql({ schema, source, contextValue });

describe('contentsPage', () => {
  it('returns the reader page with its total, limit and offset', async () => {
    const ctx = context(CTX_SPACE);
    const result = await run(
      open,
      '{ contentsPage(type: "page", limit: 5, offset: 10, tags: "a,b") { total limit offset items { id } } }',
      ctx.value,
    );
    expect(result.errors).toBeUndefined();
    expect(result.data?.contentsPage).toEqual({ total: 42, limit: 5, offset: 10, items: [] });
    expect(ctx.calls).toEqual([
      {
        spaceId: CTX_SPACE,
        args: expect.objectContaining({ type: 'page', limit: 5, offset: 10, tags: 'a,b' }),
      },
    ]);
  });

  it('defaults limit to 25 and offset to 0', async () => {
    const ctx = context(CTX_SPACE);
    const result = await run(open, '{ contentsPage { limit offset } }', ctx.value);
    expect(result.data?.contentsPage).toEqual({ limit: 25, offset: 0 });
  });

  it('answers an empty page without asking the reader when no space is known', async () => {
    const ctx = context(null);
    const result = await run(
      open,
      '{ contentsPage(limit: 7, offset: 3) { total limit offset items { id } } }',
      ctx.value,
    );
    expect(result.data?.contentsPage).toEqual({ total: 0, limit: 7, offset: 3, items: [] });
    expect(ctx.calls).toEqual([]);
  });

  it('SEC-P1-1 refuses a spaceId argument other than the request space', async () => {
    const ctx = context(CTX_SPACE);
    const result = await run(
      open,
      `{ contentsPage(spaceId: "${ARG_SPACE}") { total } }`,
      ctx.value,
    );
    expect(result.errors?.[0]?.originalError).toMatchObject({ key: 'graphql.spaceMismatch' });
    expect(ctx.calls).toEqual([]);
    await run(open, `{ contentsPage(spaceId: "${CTX_SPACE}") { total } }`, ctx.value);
    expect(ctx.calls.map((call) => call.spaceId)).toEqual([CTX_SPACE]);
  });

  it('SEC-P1-1 takes the spaceId argument without a request space only where any space is allowed', async () => {
    const query = `{ contentsPage(spaceId: "${ARG_SPACE}") { total } }`;
    const bound = context(null);
    await run(open, query, bound.value);
    expect(bound.calls).toEqual([]);
    const any = context(null, true);
    await run(open, query, any.value);
    expect(any.calls.map((call) => call.spaceId)).toEqual([ARG_SPACE]);
  });
});

describe('pinned space', () => {
  it('removes the spaceId argument from every root field', () => {
    const fields = pinned.getQueryType()?.getFields() ?? {};
    for (const field of Object.values(fields)) {
      expect(field.args.map((arg) => arg.name)).not.toContain('spaceId');
    }
    expect(
      open
        .getQueryType()
        ?.getFields()
        .contentsPage?.args.map((arg) => arg.name),
    ).toContain('spaceId');
  });

  it('rejects a spaceId argument instead of ignoring it', async () => {
    const ctx = context(CTX_SPACE);
    const result = await run(
      pinned,
      `{ contentsPage(spaceId: "${ARG_SPACE}") { total } }`,
      ctx.value,
    );
    expect(result.errors?.[0]?.message).toMatch(/Unknown argument "spaceId"/);
    expect(ctx.calls).toEqual([]);
  });

  it('lists the pinned space', async () => {
    const ctx = context(CTX_SPACE);
    const result = await run(pinned, '{ contentsPage { total } }', ctx.value);
    expect(result.data?.contentsPage).toEqual({ total: 42 });
    expect(ctx.calls.map((call) => call.spaceId)).toEqual([CTX_SPACE]);
  });
});

describe('SEC-M5 contentsPage', () => {
  /** What `reader.list` was told about counting, once per call. */
  const counted = async (source: string) => {
    const counts: unknown[] = [];
    const reader = {
      list: async (_space: string, _args: unknown, options?: { count?: boolean }) => {
        counts.push(options?.count);
        return { items: [], total: 3, limit: 25, offset: 0 };
      },
    };
    const result = await run(open, source, {
      spaceId: CTX_SPACE,
      anySpace: false,
      reader,
    } as unknown as GraphQLContext);
    expect(result.errors).toBeUndefined();
    return counts;
  };

  it('counts the total only when the query selects it', async () => {
    expect(await counted('{ contentsPage { limit items { id } } }')).toEqual([false]);
    expect(await counted('{ contentsPage { total } }')).toEqual([true]);
    expect(await counted('{ contentsPage { ... on ContentPage { all: total } } }')).toEqual([true]);
    expect(
      await counted('{ contentsPage { ...Pager } } fragment Pager on ContentPage { total }'),
    ).toEqual([true]);
  });
});

describe('SEC-M5 children', () => {
  it('hands the limit to the reader, 25 unless the query names one', async () => {
    const limits: unknown[] = [];
    const page = manablox.contentTypes.getByName('page');
    const reader = {
      get: async (id: string) => ({ id, typeId: page.id, fields: {} }),
      children: async (_id: string, limit: unknown) => {
        limits.push(limit);
        return [];
      },
    };
    const result = await run(
      open,
      '{ content(id: "p1") { ... on Page { few: children(limit: 3) { id } all: children { id } } } }',
      { spaceId: CTX_SPACE, anySpace: false, reader } as unknown as GraphQLContext,
    );
    expect(result.errors).toBeUndefined();
    expect(limits).toEqual([3, 25]);
  });
});
