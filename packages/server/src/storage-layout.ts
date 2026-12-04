import { PRIVATE_KEY_PREFIX } from '@manablox/core';
import type { RuntimeBase } from './runtime-services.js';

/** Where private objects lived before they moved under `private/`. */
const FORMER_PRIVATE_PREFIXES = ['snapshots/', 'trash/', 'imports/', 'audit-exports/'];
/** The instance meta key that records the move as done. */
const LAYOUT_KEY = 'storageLayout';
const PRIVATE_LAYOUT = 'private';
const STORAGE_LAYOUT_LOCK = 'storage-layout';

/**
 * Moves the private objects an older instance stored at the top level (snapshots, deleted
 * asset files, import staging, audit exports) under `private/`, once per instance. Assets keep
 * their keys. A driver that cannot list is left as it is. Returns how many objects moved.
 */
export async function movePrivateObjects(
  runtime: Pick<RuntimeBase, 'repos' | 'storage'> & {
    manablox: { logger: Pick<RuntimeBase['manablox']['logger'], 'info' | 'warn'> };
  },
): Promise<number> {
  const { repos, storage, manablox } = runtime;
  if ((await repos.instanceMeta.get(LAYOUT_KEY)) === PRIVATE_LAYOUT) return 0;
  const list = storage.list?.bind(storage);
  if (!list) {
    manablox.logger.warn(
      { driver: storage.name },
      'storage cannot list, so private objects stored before 0.53 stay where they are',
    );
    return 0;
  }
  return repos.locks.withLock(STORAGE_LAYOUT_LOCK, async () => {
    if ((await repos.instanceMeta.get(LAYOUT_KEY)) === PRIVATE_LAYOUT) return 0;
    let moved = 0;
    for (const prefix of FORMER_PRIVATE_PREFIXES) {
      for (const { key } of await list(prefix)) {
        await storage.put(`${PRIVATE_KEY_PREFIX}${key}`, await storage.stream(key), {
          contentType: contentTypeOf(key),
        });
        await storage.delete(key);
        moved++;
      }
    }
    await repos.instanceMeta.set(LAYOUT_KEY, PRIVATE_LAYOUT);
    manablox.logger.info({ moved }, 'private storage objects moved under private/');
    return moved;
  });
}

/** Private objects are only read back by the API, which knows what they hold. */
function contentTypeOf(key: string): string {
  if (key.endsWith('.gz')) return 'application/gzip';
  if (key.endsWith('.json')) return 'application/json';
  return 'application/octet-stream';
}
