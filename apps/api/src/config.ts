import {
  cacheConfigFromEnv,
  databaseConfigFromEnv,
  defineConfig,
  envBoolean,
  envList,
  envNumber,
  envOptional,
  envScopes,
  envServerMode,
  envString,
  loggingConfigFromEnv,
  mailConfigFromEnv,
  mediaConfigFromEnv,
  requireEnv,
  secretsConfigFromEnv,
  storageConfigFromEnv,
} from '@manablox/core';
import { plugins } from './plugins.js';

const publicUrl = envString('PUBLIC_URL', 'http://localhost:3000');
const setupToken = envOptional('SETUP_TOKEN');
const browserOrigins = envList('CORS_ORIGINS', ['http://localhost:3002']);
const adminUrl = envOptional('ADMIN_URL');
const scopes = envScopes();
const mode = envServerMode();
const vapidPublicKey = envOptional('PUSH_VAPID_PUBLIC_KEY');
const vapidPrivateKey = envOptional('PUSH_VAPID_PRIVATE_KEY');

/** Default instance config, overridable by a project's `manablox.config.ts`. */
export const config = defineConfig({
  database: databaseConfigFromEnv(),

  server: {
    host: envString('HOST', '0.0.0.0'),
    port: envNumber('PORT', 3000),
    publicUrl,
    ...(adminUrl ? { adminUrl } : {}),
    cors: { origin: browserOrigins, credentials: true },
    // `SCOPES=graphql,media` makes a public instance, like `apps/public-api`.
    ...(scopes ? { scopes } : {}),
    ...(mode ? { mode } : {}),
  },

  graphql: {
    path: '/graphql',
    maxDepth: envNumber('GRAPHQL_MAX_DEPTH', 12),
    // Parsing stops past this many tokens; larger request bodies get 413.
    maxTokens: envNumber('GRAPHQL_MAX_TOKENS', 10_000),
    maxBodyBytes: envNumber('GRAPHQL_MAX_BODY_BYTES', 100_000),
    introspection: process.env.NODE_ENV !== 'production',
    previewHeader: 'x-manablox-preview',
  },

  auth: {
    // Signs sessions. Outside production `SECRETS_KEY` and `MEDIA_SIGNING_SECRET` default to
    // keys derived from it; production sets each itself.
    secret: requireEnv('AUTH_SECRET'),
    // The first account's sign-up; without it the first start logs a setup link.
    ...(setupToken ? { setupToken } : {}),
    baseUrl: publicUrl,
    trustedOrigins: browserOrigins,
    emailAndPassword: true,
  },

  // Encrypts credentials, SSO keys and AI keys at rest.
  secrets: secretsConfigFromEnv(),

  storage: storageConfigFromEnv(),

  media: { eager: ['thumb'], ...mediaConfigFromEnv() },

  cache: cacheConfigFromEnv(60),

  // `MAIL_DRIVER`: smtp, mailpit, gmail, microsoft, resend, sendgrid, postmark, mailgun or none.
  // Dev Mailpit inbox: http://localhost:8025.
  mail: mailConfigFromEnv(),

  // Generate keys with `pnpm --filter @manablox/api push:keys`.
  push: {
    ...(vapidPublicKey ? { vapidPublicKey } : {}),
    ...(vapidPrivateKey ? { vapidPrivateKey } : {}),
    subject: envString('PUSH_VAPID_SUBJECT', 'mailto:admin@localhost'),
  },

  // Outbound calls to configured URLs (webhooks, plugin steps such as workflow HTTP nodes) may not
  // reach private addresses (SSRF guard) unless this is on.
  net: {
    allowPrivateNetwork: envBoolean('NET_ALLOW_PRIVATE_NETWORK', false),
    // Private hosts reachable anyway, as `host` or `host:port`, e.g. a self-hosted SMTP server.
    allowHosts: envList('NET_ALLOWED_HOSTS', []),
  },

  plugins,

  // Console by default; `LOG_FILE` and `LOG_HTTP_URL` add file and remote output.
  logging: loggingConfigFromEnv(),
});
