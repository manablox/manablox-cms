import { isHttpUrl } from '@manablox/core';
import { runAsActor, systemActor } from '@manablox/core/node';
import type { RuntimeBase } from './runtime-services.js';

const SPACE_URLS_LOCK = 'space-urls';

/**
 * Clears the frontend URL of each space that stored one other than http(s) before 0.53
 * refused it: the admin links and frames it, so a `javascript:` URL ran in the admin's origin.
 * Goes through the space service, so every change is audited. Returns how many it cleared.
 */
export async function clearScriptSpaceUrls(
  runtime: Pick<RuntimeBase, 'repos' | 'spaces' | 'manablox'>,
): Promise<number> {
  const { repos, spaces, manablox } = runtime;
  const stale = async () =>
    (await repos.spaces.list()).filter((space) => space.url !== null && !isHttpUrl(space.url));
  if ((await stale()).length === 0) return 0;
  const cleared = await repos.locks.withLock(SPACE_URLS_LOCK, async () => {
    const found = await stale();
    await runAsActor(systemActor('space URL check'), async () => {
      for (const space of found) await spaces.update(space.id, { url: null });
    });
    return found;
  });
  if (cleared.length) {
    manablox.logger.warn(
      { spaces: cleared.map((space) => space.machineName) },
      'cleared space URLs that were not http(s)',
    );
  }
  return cleared.length;
}
