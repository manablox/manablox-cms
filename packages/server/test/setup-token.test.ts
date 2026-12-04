import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SETUP_TOKEN_META_KEY } from '@manablox/auth';
import { createTestDatabase, type TestDatabase } from '@manablox/db/testing';
import { builtinFieldTypes } from '@manablox/fields';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { bootstrap, type ManagementRuntime, requireManagement } from '../src/bootstrap.js';
import { freshPeer } from './helpers/peer.js';

/** The first sign-up of a fresh instance needs the setup token; it never makes two superadmins. */

const ADMIN = 'http://admin.test';
const TOKEN = 'a-setup-token-for-the-tests-0123456789';

let dir: string;
const started: ManagementRuntime[] = [];
const databases: TestDatabase[] = [];

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'manablox-setup-token-'));
});

afterEach(async () => {
  for (const runtime of started.splice(0)) await runtime.shutdown();
  for (const db of databases.splice(0)) await db.drop();
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A management instance on `url`, with what it logged. */
async function boot(url: string, folder: string, setupToken?: string) {
  const logged: Array<{ msg?: string; url?: string }> = [];
  const runtime = requireManagement(
    await bootstrap({
      database: { url },
      auth: {
        secret: 'setup-token-secret-0123456789abcdef',
        trustedOrigins: [ADMIN],
        ...(setupToken ? { setupToken } : {}),
      },
      fieldTypes: builtinFieldTypes,
      logging: {
        level: 'info',
        adapters: [
          { name: 'capture', stream: { write: (line: string) => logged.push(JSON.parse(line)) } },
        ],
      },
      storage: { driver: 'local', local: { path: join(dir, folder) } },
      server: { adminUrl: ADMIN, rateLimit: false, scopes: ['rpc', 'auth'] },
    } as never),
  );
  started.push(runtime);
  return { runtime, logged };
}

/** A management instance on a database of its own. */
async function fresh(name: string, setupToken?: string) {
  const db = await createTestDatabase(name);
  databases.push(db);
  const booted = await boot(db.url, name, setupToken);
  return { ...booted, app: await createApp(booted.runtime), db };
}

const signUp = (
  app: Awaited<ReturnType<typeof fresh>>['app'],
  email: string,
  token?: string | null,
) =>
  app.request(
    '/api/auth/sign-up/email',
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: ADMIN,
        ...(token ? { 'x-manablox-setup-token': token } : {}),
      },
      body: JSON.stringify({ email, password: 'first-password-123', name: 'First' }),
    },
    freshPeer(),
  );

const messageOf = async (response: Response) =>
  ((await response.json()) as { message?: string }).message;

describe('SEC-P0-7 the first sign-up', () => {
  it('needs SETUP_TOKEN, makes its account the superadmin, then closes', async () => {
    const { runtime, app } = await fresh('server_setup_configured', TOKEN);

    const missing = await signUp(app, 'nobody@example.test');
    expect(missing.status).toBe(403);
    expect(await messageOf(missing)).toBe('auth.signUp.setupTokenRequired');
    const wrong = await signUp(app, 'nobody@example.test', `${TOKEN}x`);
    expect(wrong.status).toBe(403);
    expect(await runtime.repos.users.count()).toBe(0);

    const first = await signUp(app, 'first@example.test', TOKEN);
    expect(first.status).toBe(200);
    const [superadmin] = await runtime.repos.users.listByRole('superadmin');
    expect(superadmin?.email).toBe('first@example.test');

    const again = await signUp(app, 'second@example.test', TOKEN);
    expect(again.status).toBe(403);
    expect(await messageOf(again)).toBe('auth.signUp.closed');
    expect(await runtime.repos.users.count()).toBe(1);
  });

  it('makes a token at the first start, logs its link once and forgets it after use', async () => {
    const { runtime, app, logged, db } = await fresh('server_setup_generated');
    const link = logged.find((entry) => entry.url?.includes('token='))?.url;
    expect(link).toMatch(/^http:\/\/admin\.test\/install\?token=[\w-]{43}$/);
    const token = new URL(link as string).searchParams.get('token');
    // Only its hash is stored.
    const stored = await runtime.repos.instanceMeta.get<string>(SETUP_TOKEN_META_KEY);
    expect(stored).toBeTruthy();
    expect(stored).not.toContain(token as string);

    // A second start keeps the token and does not log it again.
    const second = await boot(db.url, 'again');
    expect(second.logged.some((entry) => entry.url?.includes('token='))).toBe(false);
    expect(await runtime.repos.instanceMeta.get(SETUP_TOKEN_META_KEY)).toBe(stored);

    expect((await signUp(app, 'nobody@example.test', 'guessed')).status).toBe(403);
    expect((await signUp(app, 'first@example.test', token)).status).toBe(200);
    expect(await runtime.repos.instanceMeta.get(SETUP_TOKEN_META_KEY)).toBeNull();
  });

  it('lets only one of concurrent sign-ups become the first account', async () => {
    const { runtime, app } = await fresh('server_setup_race', TOKEN);
    const responses = await Promise.all(
      Array.from({ length: 5 }, (_, i) => signUp(app, `racer${i}@example.test`, TOKEN)),
    );
    expect(responses.map((response) => response.status).sort()).toEqual([200, 403, 403, 403, 403]);
    expect(await runtime.repos.users.count()).toBe(1);
    expect(await runtime.repos.users.listByRole('superadmin')).toHaveLength(1);
  });

  it('refuses a SETUP_TOKEN shorter than 32 characters', async () => {
    await expect(fresh('server_setup_short', 'too-short')).rejects.toMatchObject({
      key: 'config.invalid',
    });
  });
});
