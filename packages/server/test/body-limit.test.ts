import { createTestDatabase, type TestDatabase } from '@manablox/db/testing';
import { builtinFieldTypes } from '@manablox/fields';
import type { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { bootstrap, type ManagementRuntime, requireManagement } from '../src/bootstrap.js';

const MB = 1024 * 1024;
const CONTROL_KEY = 'body-limit-control-key-0123456789';

let db: TestDatabase;
let api: ManagementRuntime;
let app: Hono;
let apiKey = '';

/** A JSON-ish body of `size` bytes, produced as it is read; `pulled` counts what was handed out. */
function streamed(size: number) {
  const chunk = new Uint8Array(256 * 1024).fill(0x20);
  const state = { pulled: 0 };
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (state.pulled >= size) {
          controller.close();
          return;
        }
        const piece = chunk.subarray(0, Math.min(chunk.length, size - state.pulled));
        state.pulled += piece.length;
        controller.enqueue(piece);
      },
    },
    { highWaterMark: 0 },
  );
  return { body, state };
}

type Auth = 'key' | 'control' | 'none';

function post(path: string, auth: Auth, body: BodyInit, headers: Record<string, string> = {}) {
  return app.request(path, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: 'https://admin.body.test',
      ...(auth === 'key' ? { 'x-api-key': apiKey } : {}),
      ...(auth === 'control' ? { authorization: `Bearer ${CONTROL_KEY}` } : {}),
      ...headers,
    },
    body,
    duplex: 'half',
  } as RequestInit);
}

beforeAll(async () => {
  db = await createTestDatabase('server_body_limit');
  api = requireManagement(
    await bootstrap({
      database: { url: db.url },
      auth: { secret: 'body-limit-secret-0123456789abcdef' },
      fieldTypes: builtinFieldTypes,
      contentTypes: [],
      logLevel: 'silent',
      server: {
        rateLimit: false,
        scopes: ['rpc', 'auth', 'control'],
        maxBodyBytes: MB,
        cors: { origin: ['https://admin.body.test'], credentials: true },
      },
      control: { apiKey: CONTROL_KEY },
    }),
  );
  app = await createApp(api);
  const admin = await api.repos.users.create({
    name: 'Admin',
    email: 'admin@body.test',
    role: 'superadmin',
    passwordHash: 'x',
  });
  apiKey = (await api.apiKeys.issue(admin.id, 'body-limit')).key;
}, 60_000);

afterAll(async () => {
  await api?.shutdown();
  await db?.drop();
});

describe('SEC-M2 request body limit', () => {
  it.each([
    ['/rpc/users/updateProfile', 'key'],
    ['/api/v1/users/updateProfile', 'key'],
    ['/api/auth/sign-in/email', 'none'],
    ['/control/v1/settings', 'control'],
  ] as const)('refuses a declared Content-Length past the limit on %s', async (path, auth) => {
    const { body, state } = streamed(4 * MB);
    const response = await post(path, auth, body, { 'content-length': String(4 * MB) });
    expect(response.status).toBe(413);
    expect(((await response.json()) as { error: { key: string } }).error.key).toBe(
      'request.body.tooLarge',
    );
    expect(state.pulled).toBe(0);
  });

  it.each([
    ['/rpc/users/updateProfile', 'key'],
    ['/api/auth/sign-in/email', 'none'],
  ] as const)(
    'stops a body without Content-Length once past the limit on %s',
    async (path, auth) => {
      const { body, state } = streamed(64 * MB);
      const response = await post(path, auth, body);
      expect(response.status).toBe(413);
      expect(state.pulled).toBeLessThan(4 * MB);
    },
  );

  it('lets a body within the limit through', async () => {
    const response = await post('/rpc/users/me', 'key', JSON.stringify({ json: null }));
    expect(response.status).toBe(200);
  });
});
