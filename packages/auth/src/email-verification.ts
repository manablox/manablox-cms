import { createHash, randomBytes } from 'node:crypto';
import { type AuditActor, ManabloxError } from '@manablox/core';
import { type Manablox, systemActor } from '@manablox/core/node';
import { type Repositories, rethrowUniqueViolation, type UserRow } from '@manablox/db';
import type { AuthMailSender } from './mail-sender.js';
import { verifyPassword } from './password.js';
import { requestDetail } from './password-reset.js';
import { userAuditor } from './user.service.js';

/** Admin route that takes `?token=`. */
export const VERIFY_EMAIL_PATH = '/verify-email';
/** Lifetime of a confirmation link. */
export const VERIFY_EMAIL_SECONDS = 24 * 60 * 60;
/** Admin route that takes `?token=`: undoes a change from the old address. */
export const REVERT_EMAIL_PATH = '/revert-email';
/** Lifetime of an undo link. */
export const REVERT_EMAIL_SECONDS = 7 * 24 * 60 * 60;
/** How recent a sign-in stands in for the password of an account without one. */
export const REAUTHENTICATE_SECONDS = 5 * 60;

/** The part of better-auth's adapter that stores and redeems tokens. */
interface VerificationStore {
  createVerificationValue(data: {
    identifier: string;
    value: string;
    expiresAt: Date;
  }): Promise<unknown>;
  consumeVerificationValue(identifier: string): Promise<{ value: string } | null>;
  findVerificationValue(identifier: string): Promise<{ value: string; expiresAt: Date } | null>;
}

interface Pending {
  userId: string;
  email: string;
  /** For a change: the address it replaces, and when it was asked for (ms). */
  from?: string;
  at?: number;
}

/** An undo link: puts `from` back while it is free. */
interface Revert {
  userId: string;
  from: string;
  to: string;
}

/** What proves the caller is the account holder, not only the holder of a session. */
export interface Reauthentication {
  /** The account's password; required when it has one. */
  currentPassword?: string | undefined;
  /** When the caller's session began; stands in for an account without a password. */
  signedInAt?: Date | undefined;
}

export type EmailChangeResult = { status: 'sent'; email: string } | { status: 'changed' };

export type EmailRevertResult = { email: string; restored: boolean };

/**
 * One-time links that confirm an address: a changed one before it applies, and the current one
 * while `auth.requireEmailVerification` holds. Only a hash of each token is stored.
 */
export class EmailVerificationService {
  private store: (() => Promise<VerificationStore>) | null = null;

  constructor(
    private readonly manablox: Manablox,
    private readonly repos: Repositories,
    private readonly sender: AuthMailSender,
  ) {}

  /** Whether confirmation mails can be sent. */
  get mailEnabled(): boolean {
    return this.sender.enabled;
  }

  /** Called by `createAuth`. */
  bind(auth: { $context: Promise<{ internalAdapter: VerificationStore }> }): void {
    this.store = async () => (await auth.$context).internalAdapter;
  }

  /** Whether unconfirmed accounts are kept from signing in; never without a transport. */
  async required(): Promise<boolean> {
    if (!this.sender.enabled) return false;
    const { settings } = await this.manablox.controls.resolved(null);
    return settings.authRequireEmailVerification;
  }

  /**
   * A self-service address change: mailed to the new address for confirmation, or applied at
   * once without a transport. SEC-M8: the caller proves the account is theirs again, with the
   * password or, for an account without one, a sign-in of the last minutes.
   */
  async requestChange(
    userId: string,
    email: string,
    proof: Reauthentication,
    headers?: Headers,
  ): Promise<EmailChangeResult> {
    const user = await this.require(userId);
    const next = email.trim().toLowerCase();
    if (next === user.email) {
      throw ManabloxError.validation(
        [{ key: 'user.email.same', path: ['email'] }],
        'user.validation.failed',
      );
    }
    await this.reauthenticated(user, proof);
    if (await this.repos.users.findByEmail(next)) throw emailTaken(next);
    if (!this.sender.enabled) {
      await this.apply(user, next, actorOf(user, headers));
      return { status: 'changed' };
    }
    if (!(await this.sender.allow(user.id))) {
      throw ManabloxError.rateLimited('auth.mails.tooMany', { id: user.id });
    }
    await this.mail(user, next, { from: user.email, at: Date.now() });
    await userAuditor(this.repos, actorOf(user, headers)).record('user.requestEmailChange', user, [
      { path: 'email', from: user.email, to: next },
    ]);
    return { status: 'sent', email: next };
  }

  /** Mails a link that confirms the current address; throttled and audited, never throws. */
  async sendConfirmation(userId: string, headers?: Headers): Promise<void> {
    try {
      const user = await this.repos.users.findById(userId);
      if (!user || user.emailVerified || !this.sender.enabled) return;
      if (!(await this.sender.allow(user.id))) return;
      await this.mail(user, user.email, null);
    } catch (error) {
      this.manablox.logger.warn(
        { err: error, userId, ...requestDetail(headers) },
        'email confirmation mail not sent',
      );
    }
  }

  /**
   * Redeems a link; a changed address takes effect, and the old one is mailed a link that
   * undoes it. A change asked for from another address, or before an undo, is void.
   */
  async confirm(token: string, headers?: Headers): Promise<{ email: string }> {
    const store = await this.requireStore();
    const row = await store.consumeVerificationValue(identifierOf('verify-email', token));
    const pending = row ? parsePending(row.value) : null;
    if (!pending) throw ManabloxError.badRequest('auth.email.tokenInvalid');
    const user = await this.repos.users.findById(pending.userId);
    if (!user) throw ManabloxError.badRequest('auth.email.tokenInvalid');
    const actor = actorOf(user, headers);
    if (pending.email === user.email) {
      if (!user.emailVerified) {
        const updated = await this.repos.users.update(user.id, { emailVerified: true });
        await userAuditor(this.repos, actor).record('user.verifyEmail', updated, [
          { path: 'emailVerified', from: false, to: true },
        ]);
      }
      return { email: user.email };
    }
    if (pending.from !== user.email || (await this.revertedSince(user.id, pending.at ?? 0))) {
      throw ManabloxError.badRequest('auth.email.tokenInvalid');
    }
    if (await this.repos.users.findByEmail(pending.email)) throw emailTaken(pending.email);
    // Mailed first: a change the old address does not hear about does not happen.
    await this.mailRevert(user, pending.email);
    await this.apply(user, pending.email, actor);
    return { email: pending.email };
  }

  /**
   * Redeems an undo link from the old address: puts it back unless another account took it
   * meanwhile, marks it confirmed and signs the account out everywhere. Changes asked for
   * before it stay void.
   */
  async revert(token: string, headers?: Headers): Promise<EmailRevertResult> {
    const store = await this.requireStore();
    const row = await store.consumeVerificationValue(identifierOf('revert-email', token));
    const revert = row ? parseRevert(row.value) : null;
    if (!revert) throw ManabloxError.badRequest('auth.email.tokenInvalid');
    const user = await this.repos.users.findById(revert.userId);
    if (!user) throw ManabloxError.badRequest('auth.email.tokenInvalid');
    const actor: AuditActor = {
      kind: 'system',
      id: null,
      label: 'email change undone',
      ...(headers ? { detail: requestDetail(headers) } : {}),
    };

    const holder = await this.repos.users.findByEmail(revert.from);
    const restored = !holder || holder.id === user.id;
    const updated = restored
      ? await this.repos.users
          .update(user.id, { email: revert.from, emailVerified: true })
          .catch((error: unknown) =>
            rethrowUniqueViolation(error, {
              constraint: 'email',
              key: 'user.email.taken',
              path: ['email'],
              params: { email: revert.from },
              errorKey: 'user.validation.failed',
            }),
          )
      : user;
    await this.repos.users.revokeSessions(user.id);
    await store.createVerificationValue({
      identifier: revertedIdentifier(user.id),
      value: String(Date.now()),
      expiresAt: new Date(Date.now() + VERIFY_EMAIL_SECONDS * 1000),
    });
    await userAuditor(this.repos, actor).record(
      'user.revertEmailChange',
      updated,
      restored && user.email !== revert.from
        ? [{ path: 'email', from: user.email, to: revert.from }]
        : [],
    );
    return { email: updated.email, restored };
  }

  /** SEC-M8: the password, or for an account without one a recent sign-in. */
  private async reauthenticated(user: UserRow, proof: Reauthentication): Promise<void> {
    const stored = await this.repos.users.findPasswordHash(user.id);
    if (stored) {
      if (proof.currentPassword && (await verifyPassword(stored, proof.currentPassword))) return;
      throw ManabloxError.validation(
        [{ key: 'user.password.incorrect', path: ['currentPassword'] }],
        'user.validation.failed',
      );
    }
    const since = proof.signedInAt ? Date.now() - proof.signedInAt.getTime() : Infinity;
    if (since > REAUTHENTICATE_SECONDS * 1000) {
      throw ManabloxError.forbidden('auth.reauthenticate');
    }
  }

  /** Whether an undo link was redeemed for the account at or after `at` (ms). */
  private async revertedSince(userId: string, at: number): Promise<boolean> {
    const store = await this.requireStore();
    const marker = await store.findVerificationValue(revertedIdentifier(userId));
    if (!marker || new Date(marker.expiresAt).getTime() <= Date.now()) return false;
    return Number(marker.value) >= at;
  }

  private async apply(user: UserRow, email: string, actor: AuditActor): Promise<void> {
    const updated = await this.repos.users
      .update(user.id, { email, emailVerified: this.sender.enabled })
      .catch((error: unknown) =>
        rethrowUniqueViolation(error, {
          constraint: 'email',
          key: 'user.email.taken',
          path: ['email'],
          params: { email },
          errorKey: 'user.validation.failed',
        }),
      );
    await userAuditor(this.repos, actor).record('user.update', updated, [
      { path: 'email', from: user.email, to: email },
    ]);
  }

  /** A confirmation link to `email`; `change` for a new address. */
  private async mail(
    user: UserRow,
    email: string,
    change: { from: string; at: number } | null,
  ): Promise<void> {
    const store = await this.requireStore();
    const token = randomBytes(24).toString('base64url');
    const expiresAt = new Date(Date.now() + VERIFY_EMAIL_SECONDS * 1000);
    await store.createVerificationValue({
      identifier: identifierOf('verify-email', token),
      value: JSON.stringify({ userId: user.id, email, ...change } satisfies Pending),
      expiresAt,
    });
    await this.sender.send(email, {
      kind: 'verifyEmail',
      name: user.name || user.email,
      email,
      change: change !== null,
      url: this.sender.link(VERIFY_EMAIL_PATH, token),
      expiresAt,
    });
  }

  /** Tells the current address of a change to `email`, with a link that undoes it. */
  private async mailRevert(user: UserRow, email: string): Promise<void> {
    const store = await this.requireStore();
    const token = randomBytes(24).toString('base64url');
    const expiresAt = new Date(Date.now() + REVERT_EMAIL_SECONDS * 1000);
    await store.createVerificationValue({
      identifier: identifierOf('revert-email', token),
      value: JSON.stringify({ userId: user.id, from: user.email, to: email } satisfies Revert),
      expiresAt,
    });
    await this.sender.send(user.email, {
      kind: 'emailChanged',
      name: user.name || user.email,
      email,
      url: this.sender.link(REVERT_EMAIL_PATH, token),
      expiresAt,
    });
  }

  private async requireStore(): Promise<VerificationStore> {
    if (!this.store) throw new Error('EmailVerificationService is not bound to an auth instance.');
    return this.store();
  }

  private async require(userId: string): Promise<UserRow> {
    const user = await this.repos.users.findById(userId);
    if (!user) throw ManabloxError.notFound('user.notFound', { id: userId });
    return user;
  }
}

function identifierOf(kind: 'verify-email' | 'revert-email', token: string): string {
  return `${kind}:${createHash('sha256').update(token).digest('hex')}`;
}

/** Holds when the account last undid a change, for as long as a confirmation link lives. */
function revertedIdentifier(userId: string): string {
  return `email-reverted:${userId}`;
}

function parsePending(value: string): Pending | null {
  const parsed = parseObject(value) as Partial<Pending> | null;
  if (typeof parsed?.userId !== 'string' || typeof parsed.email !== 'string') return null;
  return {
    userId: parsed.userId,
    email: parsed.email,
    ...(typeof parsed.from === 'string' ? { from: parsed.from } : {}),
    ...(typeof parsed.at === 'number' ? { at: parsed.at } : {}),
  };
}

function parseRevert(value: string): Revert | null {
  const parsed = parseObject(value) as Partial<Revert> | null;
  return typeof parsed?.userId === 'string' &&
    typeof parsed.from === 'string' &&
    typeof parsed.to === 'string'
    ? { userId: parsed.userId, from: parsed.from, to: parsed.to }
    : null;
}

function parseObject(value: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function emailTaken(email: string): ManabloxError {
  return ManabloxError.validation(
    [{ key: 'user.email.taken', path: ['email'], params: { email } }],
    'user.validation.failed',
  );
}

function actorOf(user: UserRow, headers: Headers | undefined): AuditActor {
  return headers
    ? { kind: 'user', id: user.id, label: user.email, detail: requestDetail(headers) }
    : systemActor('email confirmation');
}
