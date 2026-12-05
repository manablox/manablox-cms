import { createTestDatabase, type TestDatabase } from '@manablox/db/testing';
import { builtinFieldTypes } from '@manablox/fields';
import type { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { bootstrap, type ManagementRuntime, requireManagement } from '../src/bootstrap.js';
import { freshPeer } from './helpers/peer.js';

const ADMIN = 'http://admin.cross.test';
const PUBLIC = 'http://api.cross.test';
const PASSWORD = 'cross-site-password-123';

let db: TestDatabase;
let runtime: ManagementRuntime;
let app: Hono;
let cookie = '';
let apiKey = '';
let spaceId = '';

const send = (path: string, headers: Record<string, string>, body: BodyInit = '{"json":null}') =>
  app.request(
    path,
    { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body },
    freshPeer('198.51.100'),
  );

const errorKey = async (response: Response) =>
  ((await response.json()) as { error?: { key?: string } }).error?.key;

beforeAll(async () => {
  db = await createTestDatabase('server_cross_site');
  runtime = requireManagement(
    await bootstrap({
      database: { url: db.url },
      auth: { secret: 'cross-site-secret-0123456789abcdef' },
      fieldTypes: builtinFieldTypes,
      contentTypes: [],
      logLevel: 'silent',
      server: {
        publicUrl: PUBLIC,
        rateLimit: false,
        scopes: ['rpc', 'auth', 'uploads'],
        cors: { origin: [ADMIN], credentials: true },
      },
    }),
  );
  app = await createApp(runtime);
  const user = await runtime.users.create({
    name: 'Cross',
    email: 'cross@cross.test',
    password: PASSWORD,
    role: 'superadmin',
  });
  apiKey = (await runtime.apiKeys.issue(user.id, 'cross-site')).key;
  spaceId = (await runtime.repos.spaces.create({ name: 'Cross', machineName: 'cross' })).id;
  const signIn = await send(
    '/api/auth/sign-in/email',
    { origin: ADMIN },
    JSON.stringify({ email: 'cross@cross.test', password: PASSWORD }),
  );
  expect(signIn.status).toBe(200);
  cookie = signIn.headers
    .getSetCookie()
    .map((line) => line.split(';')[0])
    .join('; ');
}, 60_000);

afterAll(async () => {
  await runtime?.shutdown();
  await db?.drop();
});

describe('SEC-M15 requests a browser sends with its cookies', () => {
  it.each([
    ['another origin', { origin: 'http://evil.test' }],
    ['an opaque origin', { origin: 'null' }],
    ['a sibling site and no origin', { 'sec-fetch-site': 'same-site' }],
    ['another site and no origin', { 'sec-fetch-site': 'cross-site' }],
    ['neither origin nor fetch metadata', {}],
  ])('are refused from %s', async (_label, headers: Record<string, string>) => {
    for (const path of ['/rpc/users/me', '/api/v1/users/me', `/upload/${spaceId}`]) {
      const response = await send(path, { cookie, ...headers });
      expect(response.status, path).toBe(403);
      expect(await errorKey(response), path).toBe('request.crossSite');
    }
  });

  it.each([
    ['the admin origin', { origin: ADMIN }],
    ['the public URL', { origin: PUBLIC }],
    ['the same origin by fetch metadata', { 'sec-fetch-site': 'same-origin' }],
  ])('pass from %s', async (_label, headers: Record<string, string>) => {
    expect((await send('/rpc/users/me', { cookie, ...headers })).status).toBe(200);
  });

  it('leave API keys and requests without cookies alone', async () => {
    const evil = { origin: 'http://evil.test' };
    expect((await send('/rpc/users/me', { ...evil, 'x-api-key': apiKey })).status).toBe(200);
    expect((await send('/rpc/users/me', { ...evil, cookie, 'x-api-key': apiKey })).status).toBe(
      200,
    );
    expect((await send('/rpc/users/me', evil)).status).toBe(401);
  });
});
