import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { ManabloxError } from './errors.js';

/**
 * Secrets at rest (credentials, SSO keys, AI keys): AES-256-GCM under `secrets.key`
 * (`SECRETS_KEY`), stored as base64url `v3.<iv>.<tag>.<ciphertext>`. The context names the
 * value's place, e.g. `credentials:<space>:<id>`, and is authenticated with it, so a value
 * copied into another row does not decrypt there. Losing the key loses these values by design.
 */
const CURRENT = 'v3';

/** Values from before `manablox secrets rotate`: keyed from `auth.secret`, no context. */
const LEGACY = 'v2';

/** Fixed salt: the input is one long-lived secret, not a guessable password. */
const SALT = Buffer.from('manablox:secrets');

/** GCM tags shorter than this would make forgeries cheaper; none are accepted. */
const TAG_BYTES = 16;

function keyFrom(secret: string, info: string): Buffer {
  if (!secret) throw ManabloxError.badRequest('secret.keyMissing');
  return Buffer.from(hkdfSync('sha256', Buffer.from(secret, 'utf8'), SALT, info, 32));
}

export function encryptSecret(plaintext: string, key: string, context: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyFrom(key, 'manablox:secrets:v3'), iv, {
    authTagLength: TAG_BYTES,
  });
  cipher.setAAD(Buffer.from(context, 'utf8'));
  const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return [
    CURRENT,
    iv.toString('base64url'),
    cipher.getAuthTag().toString('base64url'),
    body.toString('base64url'),
  ].join('.');
}

/** The plaintext of a value stored for `context`; a value from before the rotation is refused. */
export function decryptSecret(stored: string, key: string, context: string): string {
  if (isLegacySecret(stored)) throw ManabloxError.unavailable('secret.rotationPending');
  return open(stored, CURRENT, keyFrom(key, 'manablox:secrets:v3'), context);
}

/** Whether a value still waits for `manablox secrets rotate`. */
export function isLegacySecret(stored: string): boolean {
  return stored.startsWith(`${LEGACY}.`);
}

/** A value from before the rotation, keyed from the old `auth.secret`; for the rotation only. */
export function decryptLegacySecret(stored: string, authSecret: string): string {
  return open(stored, LEGACY, keyFrom(authSecret, 'manablox:secrets:v2'), null);
}

/**
 * A value moved to another place, e.g. a credential a restore copies into a new space. One
 * from before the rotation is copied as it is: it has no context yet.
 */
export function resealSecret(stored: string, key: string, from: string, to: string): string {
  if (isLegacySecret(stored) || from === to) return stored;
  return encryptSecret(decryptSecret(stored, key, from), key, to);
}

function open(stored: string, version: string, key: Buffer, context: string | null): string {
  const [given, iv, tag, body, extra] = stored.split('.');
  if (given !== version || !iv || !tag || !body || extra !== undefined) {
    throw ManabloxError.badRequest('secret.undecryptable');
  }
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'), {
      authTagLength: TAG_BYTES,
    });
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    if (context !== null) decipher.setAAD(Buffer.from(context, 'utf8'));
    return Buffer.concat([
      decipher.update(Buffer.from(body, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    // A wrong key, another context and a tampered value are the same failure from here.
    throw ManabloxError.badRequest('secret.undecryptable');
  }
}

/** The last four characters, to identify a key in a form. */
export function secretHint(plaintext: string): string {
  return plaintext.slice(-4);
}

/** What each derived key is for; `manablox:key:<purpose>` keeps them apart. */
export type SecretPurpose = 'secrets' | 'media-signing' | 'site';

/**
 * The configured key for a purpose, else, outside production, one derived from `auth.secret`.
 * Production configures each key itself, so a leaked `auth.secret` opens nothing else there.
 */
export function purposeSecret(
  configured: string | undefined,
  authSecret: string | undefined,
  purpose: SecretPurpose,
): string | undefined {
  if (configured) return configured;
  if (!authSecret || process.env.NODE_ENV === 'production') return undefined;
  return Buffer.from(
    hkdfSync(
      'sha256',
      Buffer.from(authSecret, 'utf8'),
      Buffer.from('manablox:keys'),
      `manablox:key:${purpose}`,
      32,
    ),
  ).toString('base64url');
}
