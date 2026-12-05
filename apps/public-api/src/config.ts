import {
  authConfigFromEnv,
  cacheConfigFromEnv,
  databaseConfigFromEnv,
  defineConfig,
  envBoolean,
  envNumber,
  envOptional,
  envOptionalNumber,
  envString,
  loggingConfigFromEnv,
  mediaConfigFromEnv,
  PUBLIC_SCOPES,
  storageConfigFromEnv,
} from '@manablox/core';
import { manabloxFields } from '@manablox/fields';

const spaceId = envOptional('MANABLOX_SPACE_ID');
const spaceMachineName = envOptional('MANABLOX_SPACE');
const cacheTtl = envOptionalNumber('CACHE_TTL');

/** Hardened public defaults; `server.mode` drops drafts, pins the space and masks errors. */
export const config = defineConfig({
  database: databaseConfigFromEnv(),

  server: {
    host: envString('HOST', '0.0.0.0'),
    port: envNumber('PORT', 3001),
    publicUrl: envString('PUBLIC_URL', 'http://localhost:3001'),
    mode: 'public',
    scopes: [...PUBLIC_SCOPES],
    // Anonymous, so any origin is safe; public mode forces `credentials: false`.
    cors: { origin: '*', credentials: false },
    rateLimit: envOptional('RATE_LIMIT') === 'off' ? false : { window: 60_000, max: 300 },
  },

  publicApi: {
    ...(spaceId ? { spaceId } : {}),
    ...(spaceMachineName ? { spaceMachineName } : {}),
    // Opt-in, even on staging.
    introspection: envBoolean('GRAPHQL_INTROSPECTION', false),
    maxDepth: envNumber('GRAPHQL_MAX_DEPTH', 8),
    maxComplexity: envNumber('GRAPHQL_MAX_COMPLEXITY', 1000),
    ...(cacheTtl !== undefined ? { cacheTtl } : {}),
  },

  // No preview header: public mode reads none. Depth and complexity are in `publicApi`; the
  // size limits apply before either.
  graphql: {
    path: '/graphql',
    maxTokens: envNumber('GRAPHQL_MAX_TOKENS', 10_000),
    maxBodyBytes: envNumber('GRAPHQL_MAX_BODY_BYTES', 100_000),
  },

  // No auth surface is mounted and no secret is stored: production needs only
  // `MEDIA_SIGNING_SECRET`, which outside production is derived from `AUTH_SECRET`.
  auth: authConfigFromEnv(),

  storage: storageConfigFromEnv(),

  media: mediaConfigFromEnv(),

  cache: cacheConfigFromEnv(300),

  // Only plugins that add to what this instance serves. Workflows, webhooks and licenses only
  // act on the management API.
  plugins: [manabloxFields()],
  logging: loggingConfigFromEnv(),
});
