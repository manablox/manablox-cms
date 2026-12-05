import { type ErrorKey, ManabloxError, toTransportError } from '@manablox/core';
import {
  type ASTNode,
  type DocumentNode,
  type FieldNode,
  type FragmentDefinitionNode,
  type GraphQLCompositeType,
  GraphQLError,
  type GraphQLField,
  type GraphQLNamedType,
  type GraphQLSchema,
  getNamedType,
  getNullableType,
  getOperationAST,
  isCompositeType,
  isInterfaceType,
  isLeafType,
  isListType,
  isObjectType,
  Kind,
  type NamedTypeNode,
  type OperationDefinitionNode,
  parse,
  type SelectionSetNode,
  type ValidationContext,
  type ValueNode,
} from 'graphql';
import type { Plugin } from 'graphql-yoga';

/** A refusal with its code and the Manablox error extensions. */
function refusal(
  message: string,
  node: ASTNode | null,
  options: {
    code: string;
    key: ErrorKey;
    params?: Record<string, number>;
    /** Answers the status whatever the client accepts. */
    fixedStatus?: boolean;
    /**
     * A request error refused before execution: 400 for `application/graphql-response+json`,
     * 200 for plain JSON, as Yoga answers a validation error.
     */
    requestError?: boolean;
  },
): GraphQLError {
  const { message: _key, ...extensions } = toTransportError(
    ManabloxError.badRequest(options.key, options.params),
  );
  return new GraphQLError(message, {
    ...(node ? { nodes: [node] } : {}),
    extensions: {
      code: options.code,
      ...options.params,
      ...extensions,
      ...(options.fixedStatus
        ? { http: { status: extensions.status } }
        : options.requestError
          ? { http: { spec: true, status: extensions.status } }
          : {}),
    },
  });
}

/** A fixed limit, or one read from the request's context (`server` of `yoga.handle`). */
export type ContextLimit = number | ((context: Record<string, unknown>) => number);

/** Named after its limit, since validation results are cached per rule names. */
function named<T extends (context: ValidationContext) => object>(name: string, rule: T): T {
  Object.defineProperty(rule, 'name', { value: name });
  return rule;
}

/** Stops parsing a document after `maxTokens` tokens, before any rule walks it. */
export function tokenLimitPlugin(maxTokens: number): Plugin {
  return {
    onParse({ setParseFn }) {
      setParseFn((source, options) => parse(source, { ...options, maxTokens }));
    },
  };
}

/** Rejects queries deeper than `maxDepth`, following fragment spreads. */
export function depthLimitPlugin(limit: ContextLimit): Plugin {
  return {
    onValidate({ context: request, addValidationRule }) {
      const maxDepth = typeof limit === 'number' ? limit : limit(request);
      addValidationRule(
        named(`depthLimit${maxDepth}`, (context: ValidationContext) => ({
          Document(document: DocumentNode) {
            const fragments = new Map<string, FragmentDefinitionNode>();
            for (const definition of document.definitions) {
              if (definition.kind === Kind.FRAGMENT_DEFINITION) {
                fragments.set(definition.name.value, definition);
              }
            }

            const walk: Walk = { fragments, visits: 0, depths: new Map() };
            for (const definition of document.definitions) {
              if (definition.kind !== Kind.OPERATION_DEFINITION) continue;
              const depth = measure(definition, walk, new Set(), 0);
              if (walk.visits > MAX_VISITS) {
                context.reportError(tooLarge(definition));
                return;
              }
              if (depth > maxDepth) {
                context.reportError(
                  refusal(`Query exceeds the maximum depth of ${maxDepth}`, definition, {
                    code: 'QUERY_TOO_DEEP',
                    key: 'graphql.query.tooDeep',
                    params: { maxDepth },
                  }),
                );
                return;
              }
            }
          },
        })),
      );
    },
  };
}

/**
 * Selections one document may make the limit rules visit. Each fragment is walked once and
 * remembered, so only a document of that size gets here; the cap still bounds the walk.
 */
const MAX_VISITS = 10_000;

/** Shared by the depth walk over one document. */
interface Walk {
  fragments: Map<string, FragmentDefinitionNode>;
  visits: number;
  /** Depth of a fragment's own selections, counted from where it is spread. */
  depths: Map<string, number>;
}

/** `requestError` when refused before execution rather than by a validation rule. */
function tooLarge(node: ASTNode, requestError = false): GraphQLError {
  return refusal('Query has too many selections to check', node, {
    code: 'QUERY_TOO_LARGE',
    key: 'graphql.query.tooLarge',
    params: { maxSelections: MAX_VISITS },
    requestError,
  });
}

function measure(node: ASTNode, walk: Walk, visiting: Set<string>, depth: number): number {
  if (depth > 100 || ++walk.visits > MAX_VISITS) return depth;

  if (node.kind === Kind.FRAGMENT_SPREAD) {
    const name = node.name.value;
    // A cyclic fragment always trips the limit.
    if (visiting.has(name)) return Number.POSITIVE_INFINITY;
    const fragment = walk.fragments.get(name);
    if (!fragment) return depth;
    let own = walk.depths.get(name);
    if (own === undefined) {
      own = measure(fragment.selectionSet, walk, new Set([...visiting, name]), 0);
      walk.depths.set(name, own);
    }
    return depth + own;
  }

  const selections =
    'selectionSet' in node && node.selectionSet
      ? node.selectionSet.selections
      : node.kind === Kind.SELECTION_SET
        ? node.selections
        : null;

  if (!selections) return depth;

  const nextDepth = node.kind === Kind.FIELD ? depth + 1 : depth;
  let max = nextDepth;
  for (const selection of selections) {
    max = Math.max(max, measure(selection, walk, visiting, nextDepth));
  }
  return max;
}

/** The size assumed for a list without a `limit` argument or a `listSize` from the schema. */
export const DEFAULT_LIST_SIZE = 25;

/** The least a root field costs, so aliases cannot repeat a cheap one for free. */
export const ROOT_FIELD_COST = 10;

/** Root fields one operation may select, counted through fragments. */
export const MAX_ROOT_FIELDS = 20;

/**
 * A field's `extensions.listSize`: how many times its subtree is resolved, for a field without
 * a `limit` argument. `1` for a list another field already sized, such as the items of a page
 * or the nested entries of a menu; a field setting's maximum where one bounds the list.
 */
export interface CostExtensions {
  listSize?: number;
}

export interface CostOptions {
  /** The request's variables, which a `limit` may name. */
  variables?: Readonly<Record<string, unknown>> | null | undefined;
  operationName?: string | null | undefined;
  defaultListSize?: number;
}

export interface Cost {
  /** The operation that runs; `null` when the document names none that matches. */
  operation: OperationDefinitionNode | null;
  /** `POSITIVE_INFINITY` for a cyclic fragment. */
  cost: number;
  /** Root fields, counted through fragments. */
  rootFields: number;
  /** The document has more selections than the walk checks. */
  tooLarge: boolean;
}

/**
 * What an operation costs. A field costs one; a field with a selection adds its subtree times
 * its multiplier: the `limit` it is called with (a variable by the value sent), the
 * argument's default, a `listSize` from the schema, or `defaultListSize` for a list whose items
 * can nest further. A list of items with leaf fields only cannot fan out and is not
 * multiplied. Every root field costs at least `ROOT_FIELD_COST`.
 */
export function estimateCost(
  schema: GraphQLSchema,
  document: DocumentNode,
  options: CostOptions = {},
): Cost {
  const operation = getOperationAST(document, options.operationName ?? undefined);
  if (!operation) return { operation: null, cost: 0, rootFields: 0, tooLarge: false };

  const pricing: Pricing = {
    schema,
    fragments: new Map(),
    variables: options.variables ?? {},
    defaults: new Map(),
    defaultListSize: options.defaultListSize ?? DEFAULT_LIST_SIZE,
    visits: 0,
    costs: new Map(),
    roots: new Map(),
  };
  for (const definition of document.definitions) {
    if (definition.kind === Kind.FRAGMENT_DEFINITION) {
      pricing.fragments.set(definition.name.value, definition);
    }
  }
  for (const definition of operation.variableDefinitions ?? []) {
    if (definition.defaultValue) {
      pricing.defaults.set(definition.variable.name.value, definition.defaultValue);
    }
  }

  const root = priceRoot(
    operation.selectionSet,
    schema.getRootType(operation.operation) ?? null,
    pricing,
    new Set(),
  );
  return {
    operation,
    cost: root.cost,
    rootFields: root.fields,
    tooLarge: pricing.visits > MAX_VISITS,
  };
}

/**
 * Refuses operations costing more than `maxComplexity` (see `estimateCost`) or selecting more
 * than `MAX_ROOT_FIELDS` root fields. Checked before execution rather than during validation,
 * since a `limit` variable is priced by the value the request sends and validation results
 * are cached per document.
 */
export function complexityLimitPlugin(
  limit: ContextLimit,
  defaultListSize = DEFAULT_LIST_SIZE,
): Plugin {
  return {
    onExecute({ args, setResultAndStopExecution }) {
      // Yoga spreads what the host passed to `handle` into the execution context.
      const context: object = args.contextValue;
      const maxComplexity =
        typeof limit === 'number' ? limit : limit(context as Record<string, unknown>);
      const measured = estimateCost(args.schema, args.document, {
        variables: args.variableValues,
        operationName: args.operationName,
        defaultListSize,
      });
      const refused = complexityRefusal(measured, maxComplexity);
      if (refused) setResultAndStopExecution({ errors: [refused] });
    },
  };
}

function complexityRefusal(measured: Cost, maxComplexity: number): GraphQLError | null {
  const { operation } = measured;
  if (!operation) return null;
  if (measured.tooLarge) return tooLarge(operation, true);
  if (measured.rootFields > MAX_ROOT_FIELDS) {
    return refusal(`Query selects more than ${MAX_ROOT_FIELDS} root fields`, operation, {
      code: 'TOO_MANY_ROOT_FIELDS',
      key: 'graphql.query.tooManyRootFields',
      params: { maxRootFields: MAX_ROOT_FIELDS },
      requestError: true,
    });
  }
  if (measured.cost <= maxComplexity) return null;
  return refusal(
    `Query exceeds the maximum complexity of ${maxComplexity} (estimated ${Math.round(measured.cost)})`,
    operation,
    {
      code: 'QUERY_TOO_COMPLEX',
      key: 'graphql.query.tooComplex',
      params: { maxComplexity },
      requestError: true,
    },
  );
}

/** Shared by the pricing of one operation. */
interface Pricing {
  schema: GraphQLSchema;
  fragments: Map<string, FragmentDefinitionNode>;
  variables: Readonly<Record<string, unknown>>;
  /** Default values of the operation's variables. */
  defaults: Map<string, ValueNode>;
  defaultListSize: number;
  visits: number;
  /** A fragment's cost below the root; it depends on nothing but the fragment. */
  costs: Map<string, number>;
  /** A fragment's cost and field count at the root. */
  roots: Map<string, { cost: number; fields: number }>;
}

function priceRoot(
  selectionSet: SelectionSetNode,
  type: GraphQLCompositeType | null,
  pricing: Pricing,
  visiting: Set<string>,
): { cost: number; fields: number } {
  let cost = 0;
  let fields = 0;
  for (const selection of selectionSet.selections) {
    if (++pricing.visits > MAX_VISITS) break;
    if (selection.kind === Kind.FIELD) {
      fields += 1;
      cost += Math.max(ROOT_FIELD_COST, priceField(selection, type, pricing, visiting));
      continue;
    }
    if (selection.kind === Kind.INLINE_FRAGMENT) {
      const inner = priceRoot(selection.selectionSet, type, pricing, visiting);
      cost += inner.cost;
      fields += inner.fields;
      continue;
    }
    const name = selection.name.value;
    if (visiting.has(name)) return { cost: Number.POSITIVE_INFINITY, fields };
    const fragment = pricing.fragments.get(name);
    if (!fragment) continue;
    let inner = pricing.roots.get(name);
    if (inner === undefined) {
      inner = priceRoot(fragment.selectionSet, type, pricing, new Set([...visiting, name]));
      pricing.roots.set(name, inner);
    }
    cost += inner.cost;
    fields += inner.fields;
  }
  return { cost, fields };
}

function priceSelections(
  selectionSet: SelectionSetNode,
  type: GraphQLCompositeType | null,
  pricing: Pricing,
  visiting: Set<string>,
): number {
  let total = 0;
  for (const selection of selectionSet.selections) {
    if (++pricing.visits > MAX_VISITS) return total;
    if (selection.kind === Kind.FIELD) {
      total += priceField(selection, type, pricing, visiting);
      continue;
    }
    if (selection.kind === Kind.INLINE_FRAGMENT) {
      const narrowed = conditionType(selection.typeCondition, type, pricing.schema);
      total += priceSelections(selection.selectionSet, narrowed, pricing, visiting);
      continue;
    }
    // A cyclic fragment is unbounded, so fragments cannot bypass the limit.
    const name = selection.name.value;
    if (visiting.has(name)) return Number.POSITIVE_INFINITY;
    const fragment = pricing.fragments.get(name);
    if (!fragment) continue;
    let cost = pricing.costs.get(name);
    if (cost === undefined) {
      const narrowed = conditionType(fragment.typeCondition, type, pricing.schema);
      cost = priceSelections(
        fragment.selectionSet,
        narrowed,
        pricing,
        new Set([...visiting, name]),
      );
      pricing.costs.set(name, cost);
    }
    total += cost;
  }
  return total;
}

function priceField(
  field: FieldNode,
  parent: GraphQLCompositeType | null,
  pricing: Pricing,
  visiting: Set<string>,
): number {
  if (!field.selectionSet) return 1;
  const definition =
    parent && (isObjectType(parent) || isInterfaceType(parent))
      ? parent.getFields()[field.name.value]
      : undefined;
  const named = definition ? getNamedType(definition.type) : undefined;
  const child = priceSelections(
    field.selectionSet,
    named && isCompositeType(named) ? named : null,
    pricing,
    visiting,
  );
  // A field the schema does not know never executes; pricing it as a list errs high.
  return (
    1 + child * (definition ? multiplier(field, definition, pricing) : pricing.defaultListSize)
  );
}

function multiplier(
  field: FieldNode,
  definition: GraphQLField<unknown, unknown>,
  pricing: Pricing,
): number {
  const limitArgument = definition.args.find((argument) => argument.name === 'limit');
  if (limitArgument) {
    const limit = limitSent(field, pricing) ?? limitArgument.defaultValue;
    return typeof limit === 'number' && Number.isInteger(limit)
      ? Math.max(1, limit)
      : pricing.defaultListSize;
  }
  const { listSize } = definition.extensions as CostExtensions;
  if (typeof listSize === 'number') return Math.max(1, listSize);
  if (!isListType(getNullableType(definition.type))) return 1;
  return hasLeafFieldsOnly(getNamedType(definition.type)) ? 1 : pricing.defaultListSize;
}

/** The `limit` a field is called with; `undefined` when absent or `null`. */
function limitSent(field: FieldNode, pricing: Pricing): unknown {
  const value = field.arguments?.find((argument) => argument.name.value === 'limit')?.value;
  if (value?.kind === Kind.INT) return Number(value.value);
  if (value?.kind !== Kind.VARIABLE) return undefined;
  const name = value.name.value;
  if (Object.hasOwn(pricing.variables, name)) return pricing.variables[name] ?? undefined;
  const fallback = pricing.defaults.get(name);
  return fallback?.kind === Kind.INT ? Number(fallback.value) : undefined;
}

function conditionType(
  condition: NamedTypeNode | undefined,
  type: GraphQLCompositeType | null,
  schema: GraphQLSchema,
): GraphQLCompositeType | null {
  if (!condition) return type;
  const named = schema.getType(condition.name.value);
  return named && isCompositeType(named) ? named : null;
}

const leafOnly = new WeakMap<GraphQLNamedType, boolean>();

/** An object type whose fields are all scalars or enums, like a tag. */
function hasLeafFieldsOnly(type: GraphQLNamedType): boolean {
  if (!isObjectType(type)) return false;
  let known = leafOnly.get(type);
  if (known === undefined) {
    known = Object.values(type.getFields()).every((field) => isLeafType(getNamedType(field.type)));
    leafOnly.set(type, known);
  }
  return known;
}

/** Refuses introspection. Yoga's `graphiql: false` hides the IDE but leaves `__schema` queryable. */
export function disableIntrospectionPlugin(): Plugin {
  return {
    onValidate({ addValidationRule }) {
      addValidationRule((context: ValidationContext) => ({
        Field(node: FieldNode) {
          if (node.name.value !== '__schema' && node.name.value !== '__type') return;
          context.reportError(
            refusal('Introspection is disabled on this endpoint.', node, {
              code: 'INTROSPECTION_DISABLED',
              key: 'graphql.introspection.disabled',
            }),
          );
        },
      }));
    },
  };
}

export interface PersistedOperationsOptions {
  /** hash -> query text. Ships with the frontend build. */
  manifest: Record<string, string>;
  /** When false, an unknown hash is logged and the request proceeds. */
  rejectUnknown?: boolean;
  onUnknown?: (hash: string | null) => void;
}

/**
 * Allowlist mode: only manifest queries run, by `documentId` or
 * `extensions.persistedQuery.sha256Hash`. Raw `query` text is rejected.
 */
export function persistedOperationsPlugin(options: PersistedOperationsOptions): Plugin {
  const reject = options.rejectUnknown ?? true;

  return {
    onParams({ params, setParams }) {
      const hash = readHash(params);

      if (hash === null) {
        if (!reject) return;
        throw refusal('This endpoint only accepts persisted operations.', null, {
          code: 'PERSISTED_QUERY_REQUIRED',
          key: 'graphql.persisted.required',
          fixedStatus: true,
        });
      }

      const query = options.manifest[hash];
      if (query) {
        setParams({ ...params, query });
        return;
      }

      // Logged so a manifest lagging a deploy is visible.
      options.onUnknown?.(hash);
      if (!reject) return;

      throw refusal('Unknown persisted operation.', null, {
        code: 'PERSISTED_QUERY_NOT_FOUND',
        key: 'graphql.persisted.notFound',
        fixedStatus: true,
      });
    },
  };
}

function readHash(params: { query?: string; extensions?: Record<string, unknown> }): string | null {
  const extensions = params.extensions ?? {};
  const documentId = extensions.documentId;
  if (typeof documentId === 'string') return documentId;

  const persisted = extensions.persistedQuery;
  if (persisted && typeof persisted === 'object') {
    const sha = (persisted as { sha256Hash?: unknown }).sha256Hash;
    if (typeof sha === 'string') return sha;
  }
  return null;
}
