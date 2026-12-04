import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Repositories } from '@manablox/db';

/** `instance_meta` key of the generated setup token's hash. */
export const SETUP_TOKEN_META_KEY = 'setupTokenHash';

const digest = (token: string): string => createHash('sha256').update(token).digest('base64url');

/**
 * The token the first account signs up with, so whoever reaches a fresh instance first does not
 * become its superadmin. `SETUP_TOKEN` when configured; otherwise one made at the first start
 * and kept only as a hash, so the log line of that start is its only copy.
 */
export class SetupToken {
  constructor(
    private readonly repos: Pick<Repositories, 'instanceMeta'>,
    /** `auth.setupToken`, from `SETUP_TOKEN`. */
    private readonly configured: string | undefined,
  ) {}

  /** Whether the token comes from the configuration rather than the database. */
  get isConfigured(): boolean {
    return Boolean(this.configured);
  }

  /** Makes the token unless one exists; the plain token when this call made it, else `null`. */
  async ensure(): Promise<string | null> {
    if (this.configured) return null;
    const token = randomBytes(32).toString('base64url');
    const stored = await this.repos.instanceMeta.setIfAbsent(SETUP_TOKEN_META_KEY, digest(token));
    return stored === digest(token) ? token : null;
  }

  /** Whether `token` is the setup token; compared by hash, in constant time. */
  async accepts(token: string | null | undefined): Promise<boolean> {
    if (!token) return false;
    const expected = this.configured
      ? digest(this.configured)
      : await this.repos.instanceMeta.get<string>(SETUP_TOKEN_META_KEY);
    if (!expected) return false;
    const given = Buffer.from(digest(token));
    const wanted = Buffer.from(expected);
    return given.length === wanted.length && timingSafeEqual(given, wanted);
  }

  /** Forgets the generated token once the first account exists; only reads when there is none. */
  async discard(): Promise<void> {
    if ((await this.repos.instanceMeta.get(SETUP_TOKEN_META_KEY)) === null) return;
    await this.repos.instanceMeta.delete(SETUP_TOKEN_META_KEY);
  }
}
