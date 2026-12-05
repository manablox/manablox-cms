import { randomBytes } from 'node:crypto';
import { createTestDatabase, type TestDatabase } from '@manablox/db/testing';
import { builtinFieldTypes } from '@manablox/fields';
import type { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { bootstrap, type ManagementRuntime, requireManagement } from '../src/bootstrap.js';
import { peer } from './helpers/peer.js';

const ADMIN = 'http://admin.keys.test';
const PASSWORD = 'rejection-password-123';

let db: TestDatabase;
let runtime: ManagementRuntime;
let app: Hono;
let email = '';

/** A key in the right shape that was never issued, with a prefix of its own. */
const madeUp = () =>
  `mbx_${randomBytes(6).toString('hex')}_${randomBytes(24).toString('base64url')}`;

const me = (address: string, headers: Record<string, string>) =>
  app.request(
    '/rpc/users/me',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ADMIN, ...headers },
      body: JSON.stringify({ json: null }),
    },
    peer(address),
  );

const rejectedCount = () => runtime.repos.audit.count({ actions: ['apiKey.rejected'] });

beforeAll(async () => {
  db = await createTestDatabase('server_api_key_rejection');
  runtime = requireManagement(
    await bootstrap({
      database: { url: db.url },
      auth: { secret: 'api-key-rejection-secret-0123456789' },
      fieldTypes: builtinFieldTypes,
      contentTypes: [],
      logLevel: 'silent',
      server: {
        rateLimit: { window: 60_000, max: 4 },
        scopes: ['rpc', 'auth'],
        cors: { origin: [ADMIN], credentials: true },
      },
    }),
  );
  app = await createApp(runtime);
  email = 'keys@keys.test';
  await runtime.users.create({ name: 'Keys', email, password: PASSWORD, role: 'superadmin' });
}, 60_000);

afterAll(async () => {
  await runtime?.shutdown();
  await db?.drop();
});

describe('SEC-M3 API keys that were never issued', () => {
  it('answer 401 instead of falling back to the session', async () => {
    const signIn = await app.request(
      '/api/auth/sign-in/email',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ADMIN },
        body: JSON.stringify({ email, password: PASSWORD }),
      },
      peer('192.0.2.10'),
    );
    expect(signIn.status).toBe(200);
    const cookie = signIn.headers
      .getSetCookie()
      .map((line) => line.split(';')[0])
      .join('; ');
    expect((await me('192.0.2.10', { cookie })).status).toBe(200);

    const response = await me('192.0.2.10', { cookie, 'x-api-key': madeUp() });
    expect(response.status).toBe(401);
    expect(((await response.json()) as { error: { key: string } }).error.key).toBe(
      'auth.apiKey.invalid',
    );
  });

  it('count against the address that sends them, whatever the key', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) {
      statuses.push((await me('192.0.2.20', { 'x-api-key': madeUp() })).status);
    }
    expect(statuses[0]).toBe(401);
    expect(statuses).toContain(429);
  });

  it('are audited once per address and minute, not once per request', async () => {
    // Entries of the test before land late: `record` is not awaited by the request.
    await new Promise((resolve) => setTimeout(resolve, 200));
    const before = await rejectedCount();
    for (let i = 0; i < 3; i++) await me('192.0.2.30', { 'x-api-key': madeUp() });
    await me('192.0.2.31', { 'x-api-key': madeUp() });
    // `record` is not awaited by the request.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect((await rejectedCount()) - before).toBe(2);
  });
});
