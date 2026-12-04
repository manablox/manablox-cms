import { Repository } from './base.js';

/** Held while the first account is made: by a sign-up, or by the control API's owner. */
export const FIRST_ACCOUNT_LOCK = 'first-account';

/** Serialises instance-wide operations across processes. */
export class LockRepository extends Repository {
  /** Runs `fn` while no other holder of `name` runs; its writes commit as they go. */
  withLock<T>(name: string, fn: () => Promise<T>): Promise<T> {
    return this.dialect.withLock(this.db, name, fn);
  }
}
