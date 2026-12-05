import { createCipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decryptSecret } from '@manablox/core/node';
import { createTestDatabase, type TestDatabase } from '@manablox/db/testing';
import { builtinFieldTypes } from '@manablox/fields';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootstrap, type ManagementRuntime, requireManagement } from '../src/bootstrap.js';
import { pendingSecrets, rotateStoredSecrets } from '../src/secret-rotation.js';

/** Values stored before `SECRETS_KEY`, and `manablox secrets rotate`, which moves them over. */

const AUTH_SECRET = 'rotation-auth-secret-0123456789abcdef';

/** A value as stored before the rotation: keyed from the auth secret, no context. */
function legacyValue(plaintext: string, authSecret: string): string {
  const key = Buffer.from(
    hkdfSync('sha256', authSecret, 'manablox:secrets', 'manablox:secrets:v2', 32),
  );
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return ['v2', iv, cipher.getAuthTag(), body].map((part) => part.toString('base64url')).join('.');
}

let db: TestDatabase;
let dir: string;
const started: ManagementRuntime[] = [];

beforeAll(async () => {
  db = await createTestDatabase('secret_rotation');
  dir = await mkdtemp(join(tmpdir(), 'manablox-secret-rotation-'));
});

afterAll(async () => {
  for (const runtime of started.splice(0)) await runtime.shutdown();
  await db?.drop();
  if (dir) await rm(dir, { recursive: true, force: true });
});

type Logged = Array<{ msg?: string; pending?: number; level?: number }>;

/** The instance's config on the shared database, logging into `logged`. */
function configLogging(logged: Logged) {
  return {
    database: { url: db.url },
    auth: { secret: AUTH_SECRET },
    fieldTypes: builtinFieldTypes,
    logging: {
      level: 'info',
      adapters: [
        { name: 'capture', stream: { write: (line: string) => logged.push(JSON.parse(line)) } },
      ],
    },
    storage: { driver: 'local', local: { path: join(dir, 'files') } },
    server: { rateLimit: false, scopes: ['rpc'] },
  } as never;
}

/** A management instance on the shared database, with what it logged. */
async function boot() {
  const logged: Logged = [];
  const runtime = requireManagement(await bootstrap(configLogging(logged)));
  started.push(runtime);
  return { runtime, logged };
}

describe('SEC-M9 manablox secrets rotate', () => {
  it('names the waiting values at the start, refuses them, and moves them over once', async () => {
    const first = await boot();
    const space = await first.runtime.repos.spaces.create({
      name: 'Rotation',
      machineName: 'rotation',
      url: 'https://rotation.test',
      defaultLocale: 'en',
      locales: ['en'],
    });
    const credential = await first.runtime.repos.credentials.create({
      spaceId: space.id,
      name: 'Old',
      slug: 'old',
      kind: 'custom',
      data: legacyValue(JSON.stringify({ token: 'tok-123' }), AUTH_SECRET),
      hint: null,
    });
    await first.runtime.repos.ssoProviders.create({
      providerId: 'corp',
      name: 'Corp',
      issuer: 'https://idp.corp.test',
      domain: 'corp.test',
      oidcConfig: JSON.stringify({
        issuer: 'https://idp.corp.test',
        clientId: 'manablox',
        clientSecret: legacyValue('client-secret', AUTH_SECRET),
      }),
      samlConfig: null,
      requireSso: false,
      showOnSignIn: false,
      createAccounts: true,
      defaultGrants: [],
    });

    const { runtime, logged } = await boot();
    expect(logged).toContainEqual(
      expect.objectContaining({
        pending: 2,
        msg: expect.stringMatching(/manablox secrets rotate/),
      }),
    );
    await expect(runtime.credentials.resolve(space.id, credential.id)).rejects.toMatchObject({
      key: 'secret.rotationPending',
      status: 503,
    });

    // The wrong old secret moves nothing.
    const rotation: Logged = [];
    await expect(
      rotateStoredSecrets(configLogging(rotation), 'not the secret they were stored with'),
    ).rejects.toMatchObject({
      key: 'secret.undecryptable',
    });
    expect(await pendingSecrets(runtime)).toBe(2);

    expect(await rotateStoredSecrets(configLogging(rotation), AUTH_SECRET)).toEqual([
      { name: 'credentials', rotated: 1 },
      { name: 'sso providers', rotated: 1 },
    ]);
    expect(await pendingSecrets(runtime)).toBe(0);
    // The rotation does not start the instance, so it never asks for itself.
    expect(rotation.map((entry) => entry.msg)).not.toContainEqual(
      expect.stringMatching(/manablox secrets rotate/),
    );
    expect((await runtime.credentials.resolve(space.id, credential.id)).data).toEqual({
      token: 'tok-123',
    });
    const provider = await runtime.repos.ssoProviders.findByProviderId('corp');
    const { clientSecret } = JSON.parse(provider?.oidcConfig ?? '{}') as { clientSecret: string };
    const key = runtime.manablox.config.secrets.key as string;
    expect(decryptSecret(clientSecret, key, 'sso_providers:corp:clientSecret')).toBe(
      'client-secret',
    );

    // Once: a second run finds nothing.
    expect(await rotateStoredSecrets(configLogging(rotation), AUTH_SECRET)).toEqual([
      { name: 'credentials', rotated: 0 },
      { name: 'sso providers', rotated: 0 },
    ]);
  });
});
