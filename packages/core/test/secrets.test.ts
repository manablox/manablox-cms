import { createCipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ManabloxError } from '../src/errors.js';
import {
  decryptLegacySecret,
  decryptSecret,
  encryptSecret,
  isLegacySecret,
  purposeSecret,
  resealSecret,
  secretHint,
} from '../src/secrets.node.js';

const KEY = 'a secrets key, long enough to be one';
const HERE = 'credentials:space-a:row-1';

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

const keyOf = (error: unknown) => (ManabloxError.is(error) ? error.key : String(error));

function failure(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return keyOf(error);
  }
  return 'no error';
}

describe('secrets at rest', () => {
  it('round-trips a value in its context, as v3', () => {
    const stored = encryptSecret('sk-ant-abc123', KEY, HERE);
    expect(stored.startsWith('v3.')).toBe(true);
    expect(stored).not.toContain('sk-ant');
    expect(decryptSecret(stored, KEY, HERE)).toBe('sk-ant-abc123');
  });

  it('writes a different ciphertext every time', () => {
    expect(encryptSecret('same', KEY, HERE)).not.toBe(encryptSecret('same', KEY, HERE));
  });

  it('refuses another key, a tampered value and anything but the format', () => {
    const stored = encryptSecret('sk-ant-abc123', KEY, HERE);
    expect(failure(() => decryptSecret(stored, 'another key', HERE))).toBe('secret.undecryptable');

    const [version, iv, tag, body] = stored.split('.');
    const bytes = Buffer.from(body as string, 'base64url');
    bytes[0] = (bytes[0] as number) ^ 0x01;
    const flipped = [version, iv, tag, bytes.toString('base64url')].join('.');
    expect(failure(() => decryptSecret(flipped, KEY, HERE))).toBe('secret.undecryptable');
    expect(failure(() => decryptSecret('not-even-close', KEY, HERE))).toBe('secret.undecryptable');
    expect(failure(() => decryptSecret(stored.replace(/^v3\./, 'v9.'), KEY, HERE))).toBe(
      'secret.undecryptable',
    );
  });

  it('refuses to store anything without a key', () => {
    expect(failure(() => encryptSecret('sk-ant-abc123', '', HERE))).toBe('secret.keyMissing');
  });

  it('hints at a value by its last four characters', () => {
    expect(secretHint('sk-ant-api03-xyz789')).toBe('z789');
  });

  it('SEC-L4 refuses a value copied into another row or space', () => {
    const stored = encryptSecret('sk-ant-abc123', KEY, HERE);
    for (const elsewhere of ['credentials:space-a:row-2', 'credentials:space-b:row-1', '']) {
      expect(failure(() => decryptSecret(stored, KEY, elsewhere))).toBe('secret.undecryptable');
    }
  });

  it('SEC-L4 refuses a shortened authentication tag', () => {
    const [version, iv, tag, body] = encryptSecret('sk-ant-abc123', KEY, HERE).split('.');
    const short = Buffer.from(tag as string, 'base64url')
      .subarray(0, 4)
      .toString('base64url');
    expect(failure(() => decryptSecret([version, iv, short, body].join('.'), KEY, HERE))).toBe(
      'secret.undecryptable',
    );
  });

  it('moves a value to another place, and leaves one from before the rotation as it is', () => {
    const stored = encryptSecret('sk-ant-abc123', KEY, HERE);
    const moved = resealSecret(stored, KEY, HERE, 'credentials:space-b:row-9');
    expect(decryptSecret(moved, KEY, 'credentials:space-b:row-9')).toBe('sk-ant-abc123');
    const legacy = legacyValue('sk-ant-abc123', 'the old auth secret');
    expect(resealSecret(legacy, KEY, HERE, 'credentials:space-b:row-9')).toBe(legacy);
  });
});

describe('SEC-M9 values from before the secrets key', () => {
  const AUTH_SECRET = 'the auth secret they were stored with';

  it('are refused until the rotation, which alone reads them with the auth secret', () => {
    const legacy = legacyValue('sk-ant-abc123', AUTH_SECRET);
    expect(isLegacySecret(legacy)).toBe(true);
    expect(isLegacySecret(encryptSecret('x', KEY, HERE))).toBe(false);

    let refused: unknown;
    try {
      decryptSecret(legacy, KEY, HERE);
    } catch (error) {
      refused = error;
    }
    expect(refused).toMatchObject({ key: 'secret.rotationPending', status: 503 });
    expect(decryptLegacySecret(legacy, AUTH_SECRET)).toBe('sk-ant-abc123');
    expect(failure(() => decryptLegacySecret(legacy, 'another secret'))).toBe(
      'secret.undecryptable',
    );
  });

  it('are refused by the rotation with a shortened tag', () => {
    const [version, iv, tag, body] = legacyValue('sk-ant-abc123', AUTH_SECRET).split('.');
    const short = Buffer.from(tag as string, 'base64url')
      .subarray(0, 4)
      .toString('base64url');
    expect(
      failure(() => decryptLegacySecret([version, iv, short, body].join('.'), AUTH_SECRET)),
    ).toBe('secret.undecryptable');
  });
});

describe('SEC-M9 keys for each purpose', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('takes a configured key as it is', () => {
    expect(purposeSecret('configured', 'auth', 'secrets')).toBe('configured');
  });

  it('derives a missing one from the auth secret outside production, one per purpose', () => {
    const secrets = purposeSecret(undefined, 'auth secret', 'secrets');
    const media = purposeSecret(undefined, 'auth secret', 'media-signing');
    expect(secrets).toMatch(/^[\w-]{43}$/);
    expect(new Set([secrets, media, purposeSecret(undefined, 'auth secret', 'site')]).size).toBe(3);
    expect(secrets).not.toContain('auth secret');
    expect(purposeSecret(undefined, 'auth secret', 'secrets')).toBe(secrets);
    expect(purposeSecret(undefined, undefined, 'secrets')).toBeUndefined();
  });

  it('derives nothing in production', () => {
    vi.stubEnv('NODE_ENV', 'production');
    expect(purposeSecret(undefined, 'auth secret', 'secrets')).toBeUndefined();
  });
});
