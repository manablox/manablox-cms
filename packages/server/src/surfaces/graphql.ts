import {
  buildSchema,
  type CachedGraphQL,
  createGraphQLServer,
  createTouchedIds,
  type GraphQLRequestParams,
  graphqlCacheKey,
  responseCachePlugin,
  responseDigestPlugin,
  type YogaOptions,
} from '@manablox/api-graphql';
import { allowedTypeIds, assertCan, isSuperadmin } from '@manablox/auth';
import type { ResponseMeta } from '@manablox/cache';
import {
  ENVIRONMENT_HEADER,
  featureDenied,
  isUuid,
  ManabloxError,
  type ResolvedScope,
  stagingIdOf,
} from '@manablox/core';
import {
  blockDeliveries,
  cachedSpaceRows,
  createLoaders,
  DeliveryReader,
} from '@manablox/services';
import type { Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { Runtime } from '../bootstrap.js';
import { errorResponse } from '../errors.js';
import { principal, principalOf } from '../middleware/principal.js';
import { markCached } from '../middleware/served.js';
import { DELIVERY_METRICS, usageRefusal } from '../middleware/usage-gate.js';
import type { SurfaceMode } from './mode.js';
import { publicScopeOf, publicSpaceOf } from './public-host.js';

/** The delivery GraphQL API. Public instances have no preview, no credential lookup, and published-only loaders. */
export function mountGraphQL(app: Hono, runtime: Runtime, mode: SurfaceMode): void {
  const { manablox } = runtime;
  const previewHeader = manablox.config.graphql.previewHeader ?? 'x-manablox-preview';
  const limits = queryLimits(runtime, mode);
  const yoga = createGraphQLServer({
    manablox,
    maxDepth: limits.of('maxDepth'),
    maxComplexity: limits.of('maxComplexity'),
    // The request's space environment on public; otherwise the headers that select the data.
    // An instance superadmin without a space header gets every space's production types.
    schemaSpaceId: (_request, server) => {
      const access = server.access as Access;
      return access.scope ?? (access.anySpace ? undefined : access.spaceId);
    },
    ...(mode.isPublic ? publicServerOptions(runtime, mode) : {}),
    buildContext: deliveryContext(runtime, mode),
  });

  if (mode.isPublic) assertNoMutations(runtime, mode.pinnedSpaceId);
  // Hits are answered before Yoga; persisted operations resolve inside it, so they are not.
  const answersEarly =
    mode.isPublic &&
    manablox.config.cache.enabled &&
    !manablox.config.publicApi.persistedOperations;

  // Only what goes beyond the published production of one space needs a principal: preview,
  // another environment, or no space header. Other requests stay anonymous delivery.
  const caller = principal(runtime, {
    when: (c) =>
      !mode.isPublic &&
      (c.req.header(previewHeader) !== undefined ||
        c.req.header(ENVIRONMENT_HEADER) !== undefined ||
        !c.req.header(SPACE_HEADER)),
  });

  // Before anything reads the body; parsing and the limit rules only see what fits.
  const maxBodyBytes = manablox.config.graphql.maxBodyBytes;
  const sized = bodyLimit({
    maxSize: maxBodyBytes,
    onError: (c) =>
      errorResponse(c, ManabloxError.tooLarge('graphql.body.tooLarge', { max: maxBodyBytes })),
  });

  app.all(manablox.config.graphql.path, sized, caller, async (c) => {
    // Shared with the yoga context, so the plugins fill it for the cache middleware.
    const delivery: ResponseMeta = {};
    c.set('delivery', delivery);
    let access: Access;
    try {
      access = mode.isPublic
        ? await publicAccess(runtime, c)
        : await managementAccess(runtime, c, previewHeader);
    } catch (error) {
      return errorResponse(c, error);
    }
    const { spaceId, scope, preview } = access;
    // Staging is never indexed.
    if (stagingIdOf(scope)) c.header('x-robots-tag', 'noindex, nofollow');
    const refused = await deliveryRefusal(runtime, c, spaceId, preview);
    if (refused) return refused;
    const spaceLimits = await limits.forSpace(spaceId ?? null);
    let request = c.req.raw;
    if (answersEarly && !preview) {
      const early = await readParams(c);
      if (early) request = early.request;
      if (early?.params.query) {
        const key = graphqlCacheKey(spaceId ?? null, scope, early.params, spaceLimits);
        const hit = await runtime.cache.get<CachedGraphQL>(key);
        if (hit && acceptsJson(c, hit.contentType)) {
          delivery.digest = hit.digest;
          markCached(c);
          return c.body(hit.body, 200, {
            'content-type': hit.contentType,
            'content-length': String(Buffer.byteLength(hit.body)),
            ...(stagingIdOf(scope) ? { 'x-robots-tag': 'noindex, nofollow' } : {}),
          });
        }
      }
    }
    const response = await yoga.handle(request, {
      delivery,
      limits: spaceLimits,
      access,
    } as never);
    if (delivery.cached) markCached(c);
    if (stagingIdOf(scope)) response.headers.set('x-robots-tag', 'noindex, nofollow');
    // What a principal reads is its own.
    if (access.personal) response.headers.set('cache-control', 'private, no-store');
    return response;
  });
}

/** The header naming the space of a management request. */
const SPACE_HEADER = 'x-manablox-space';

/** What a request may read, decided before Yoga runs. */
interface Access {
  /** The space every read stays in; `null` only for an instance superadmin without a header. */
  spaceId: string | null;
  /** The environment of `spaceId`; production when absent. */
  scope: ResolvedScope | null;
  /** Reads drafts. */
  preview: boolean;
  /** Production types the principal's grants cover, `null` for all; see `DeliveryReader`. */
  grantedTypeIds: string[] | null;
  /** A root field's `spaceId` names the space: an instance superadmin without a space header. */
  anySpace: boolean;
  /** Read for a principal, so never stored by a shared cache. */
  personal: boolean;
}

/** Public: the space and environment of the API host, published only. */
async function publicAccess(runtime: Runtime, c: Context): Promise<Access> {
  const spaceId = publicSpaceOf(c);
  // Hidden until its import finished.
  if (spaceId && !(await runtime.spaces.isReady(spaceId))) {
    throw ManabloxError.notFound('space.notFound', { spaceId });
  }
  const scope = publicScopeOf(c);
  return { spaceId, scope, preview: false, grantedTypeIds: null, anySpace: false, personal: false };
}

/**
 * Management: the space header names the one space a request reads, so its switches and
 * quotas apply; only an instance superadmin may leave it out and name spaces per field.
 * Anonymous requests read the published production. Drafts and other environments need a
 * principal allowed to read the space, and show only the types its grants cover.
 */
async function managementAccess(
  runtime: Runtime,
  c: Context,
  previewHeader: string,
): Promise<Access> {
  const caller = principalOf(c);
  const preview = c.req.header(previewHeader) !== undefined;
  const named = c.req.header(SPACE_HEADER);
  if (!named) {
    if (!isSuperadmin(caller)) throw ManabloxError.badRequest('graphql.spaceRequired');
    return {
      spaceId: null,
      scope: null,
      preview,
      grantedTypeIds: null,
      anySpace: true,
      personal: true,
    };
  }
  if (!isUuid(named)) throw ManabloxError.badRequest('graphql.spaceRequired');
  // Hidden until its import finished.
  if (!(await runtime.spaces.isReady(named))) {
    throw ManabloxError.notFound('space.notFound', { spaceId: named });
  }
  // Before the environment: it refuses a caller without grants, which a pending session is.
  if (caller?.twoFactorPending) throw ManabloxError.forbidden('auth.twoFactor.enrolmentRequired');
  // The environment header, production when absent; another one needs `environments`, and a
  // key limited to environments only those. A caller outside the space is refused first.
  const scope = await runtime.environments.forRequest(
    named,
    c.req.header(ENVIRONMENT_HEADER) ?? null,
    caller,
  );
  if (!preview && scope.production) {
    return {
      spaceId: named,
      scope,
      preview,
      grantedTypeIds: null,
      anySpace: false,
      personal: false,
    };
  }
  if (!caller) throw ManabloxError.unauthorized();
  assertCan(caller, named, 'content:read');
  return {
    spaceId: named,
    scope,
    preview,
    grantedTypeIds: allowedTypeIds(caller, named, 'content:read'),
    anySpace: false,
    personal: true,
  };
}

/**
 * The request's parameters as Yoga reads them (GET query string, JSON POST), with the request
 * to hand Yoga afterwards since the body is read here; `null` for anything else.
 */
async function readParams(
  c: Context,
): Promise<{ params: GraphQLRequestParams; request: Request } | null> {
  const raw = c.req.raw;
  try {
    if (raw.method === 'GET') {
      const url = new URL(raw.url);
      const query = url.searchParams.get('query');
      if (!query) return null;
      const variables = url.searchParams.get('variables');
      return {
        params: {
          query,
          variables: variables ? (JSON.parse(variables) as Record<string, unknown>) : null,
          operationName: url.searchParams.get('operationName'),
        },
        request: raw,
      };
    }
    if (raw.method !== 'POST') return null;
    if (!(raw.headers.get('content-type') ?? '').includes('application/json')) return null;
    const text = await raw.text();
    const request = new Request(raw.url, { method: 'POST', headers: raw.headers, body: text });
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return { params: {}, request };
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return { params: {}, request };
    const { query, variables, operationName } = body as Record<string, unknown>;
    if (typeof query !== 'string') return { params: {}, request };
    return {
      params: {
        query,
        variables:
          variables && typeof variables === 'object'
            ? (variables as Record<string, unknown>)
            : null,
        operationName: typeof operationName === 'string' ? operationName : null,
      },
      request,
    };
  } catch {
    return null;
  }
}

/** Whether Yoga would answer this request with the stored type: plain JSON, unless asked otherwise. */
function acceptsJson(c: Context, contentType: string): boolean {
  if (!contentType.startsWith('application/json')) return false;
  return !(c.req.header('accept') ?? '').includes('application/graphql-response+json');
}

interface QueryLimits {
  maxDepth: number;
  maxComplexity: number;
}

/** Config sets the defaults; `graphql.depth` and `graphql.complexity` override them per space. */
function queryLimits(runtime: Runtime, mode: SurfaceMode) {
  const { manablox } = runtime;
  const publicConfig = manablox.config.publicApi;
  const defaults: QueryLimits = mode.isPublic
    ? { maxDepth: publicConfig.maxDepth ?? 8, maxComplexity: publicConfig.maxComplexity ?? 1000 }
    : {
        maxDepth: manablox.config.graphql.maxDepth,
        maxComplexity: manablox.config.graphql.maxComplexity,
      };
  return {
    /** A space's limits, handed to yoga with the request. */
    forSpace: async (spaceId: string | null): Promise<QueryLimits> => {
      const resolved = await manablox.controls.resolved(spaceId);
      const set = resolved.rateLimitScopes ?? {};
      return {
        maxDepth: set['graphql.depth'] ? resolved.rateLimits['graphql.depth'] : defaults.maxDepth,
        maxComplexity: set['graphql.complexity']
          ? resolved.rateLimits['graphql.complexity']
          : defaults.maxComplexity,
      };
    },
    /** One limit, read back from the request's context. */
    of:
      (name: keyof QueryLimits) =>
      (context: Record<string, unknown>): number =>
        (context.limits as QueryLimits | undefined)?.[name] ?? defaults[name],
  };
}

/** Public instances: masked errors, a pinned space, persisted operations and the response cache. */
function publicServerOptions(runtime: Runtime, mode: SurfaceMode): Partial<YogaOptions> {
  const { manablox } = runtime;
  const publicConfig = manablox.config.publicApi;
  return {
    introspection: publicConfig.introspection ?? false,
    // Always masked, regardless of NODE_ENV.
    maskedErrors: true,
    pinnedSpace: true,
    ...(publicConfig.persistedOperations
      ? { persistedOperations: publicConfig.persistedOperations }
      : {}),
    plugins: [
      errorFlagPlugin(),
      // Before the cache, which stores the digest it computes.
      responseDigestPlugin(),
      // Anonymous, so one entry serves every viewer.
      ...(manablox.config.cache.enabled
        ? [
            responseCachePlugin({
              cache: runtime.cache,
              ttl: mode.cacheTtl,
              onHit: (key) => manablox.logger.debug({ key }, 'delivery cache hit'),
            }),
          ]
        : []),
    ],
  };
}

/** A request's resolver context: loaders and the delivery reader for its space and scope. */
function deliveryContext(runtime: Runtime, mode: SurfaceMode): YogaOptions['buildContext'] {
  const { manablox } = runtime;
  const spaceRows = cachedSpaceRows(manablox, runtime.repos);
  return async (_request, server) => {
    const { spaceId, scope, preview, grantedTypeIds, anySpace } = server.access as Access;
    // Bound to the request's space; assets only once published, except in preview.
    const loaders = createLoaders(runtime.repos, !preview, {
      spaceId,
      environment: scope,
      publishedAssetsOnly: !preview,
      spaceRows,
    });
    const touched = mode.isPublic ? createTouchedIds() : undefined;

    return {
      manablox,
      repos: runtime.repos,
      content: runtime.content,
      media: runtime.media,
      menus: runtime.menus,
      loaders,
      reader: new DeliveryReader({
        manablox,
        repos: runtime.repos,
        loaders,
        menus: runtime.menus,
        spaceId,
        scope,
        published: !preview,
        grantedTypeIds,
        touched,
      }),
      preview,
      // The management `/media` serves only production-published assets to anyone.
      mediaGrants: !mode.isPublic && !mode.plugin && (preview || stagingIdOf(scope) !== null),
      spaceId,
      anySpace,
      scope,
      blockData: await blockDeliveries(manablox, spaceId),
      ...(touched ? { touched } : {}),
    };
  };
}

/** Preview needs the visual editor; delivery needs `graphqlDelivery` and usage left. */
async function deliveryRefusal(
  { manablox }: Runtime,
  c: Context,
  spaceId: string | null | undefined,
  preview: boolean,
): Promise<Response | null> {
  if (preview) {
    const editor = await manablox.controls.feature(spaceId ?? null, 'visualEditor');
    return editor.enabled ? null : errorResponse(c, featureDenied('visualEditor', editor));
  }
  if (!(await manablox.controls.feature(spaceId ?? null, 'graphqlDelivery')).enabled) {
    return c.notFound();
  }
  return (await usageRefusal(c, manablox, spaceId, DELIVERY_METRICS)) ?? null;
}

/** Flags a result carrying errors, validation failures included. */
function errorFlagPlugin(): NonNullable<YogaOptions['plugins']>[number] {
  return {
    onResultProcess({ result, serverContext }) {
      const meta = (serverContext as { delivery?: ResponseMeta }).delivery;
      if (!meta) return;
      const results = Array.isArray(result) ? result : [result];
      meta.hasErrors = results.some(
        (each) => !each || Symbol.asyncIterator in each || Boolean(each.errors?.length),
      );
    },
  };
}

/** Refuses to start if the delivery schema has a mutation or subscription, e.g. from a plugin. */
function assertNoMutations(runtime: Runtime, spaceId: string | null): void {
  const schema = buildSchema(runtime.manablox, { pinnedSpace: true, spaceId });
  if (schema.getMutationType() || schema.getSubscriptionType()) {
    throw ManabloxError.badRequest('publicApi.schema.notReadOnly');
  }
}
