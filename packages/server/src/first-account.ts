import { FIRST_ACCOUNT_LOCK } from '@manablox/db';
import type { MiddlewareHandler } from 'hono';
import type { RuntimeBase } from './runtime-services.js';

/**
 * Serialises sign-ups while the instance has no account, across processes: of two at once only
 * the first becomes the superadmin, and the second finds sign-up closed.
 */
export function firstAccountLock(runtime: Pick<RuntimeBase, 'repos' | 'users'>): MiddlewareHandler {
  return async (_c, next) => {
    if (!(await runtime.users.setupNeeded())) return next();
    await runtime.repos.locks.withLock(FIRST_ACCOUNT_LOCK, () => next());
  };
}

/**
 * Logs how to create the first account while the instance has none: the setup link with a token
 * made now, which this start alone logs; otherwise where the token comes from. Drops the stored
 * token once an account exists.
 */
export async function announceSetup(
  runtime: Pick<RuntimeBase, 'manablox' | 'users' | 'setupToken'>,
): Promise<void> {
  const { manablox, users, setupToken } = runtime;
  if (!(await users.setupNeeded())) {
    await setupToken.discard();
    return;
  }
  const url = `${manablox.config.server.adminUrl.replace(/\/+$/, '')}/install`;
  if (setupToken.isConfigured) {
    manablox.logger.info({ url }, 'no account yet: create the first one with SETUP_TOKEN');
    return;
  }
  const token = await setupToken.ensure();
  if (token) {
    manablox.logger.warn(
      { url: `${url}?token=${token}` },
      'no account yet: open this link to create the first one; it is logged only this once',
    );
    return;
  }
  manablox.logger.warn(
    { url },
    'no account yet: the setup link was logged at the first start; set SETUP_TOKEN or run ' +
      '`manablox user create` instead',
  );
}
