import { api, useSpaceStore } from '@manablox/admin-sdk';
import { reactive } from 'vue';
import { mediaPath } from './model/canvas';

/**
 * Grants for the canvas, shared by every canvas of the admin. The canvas runs on the site's
 * origin, which the admin's session cookie does not reach, so the admin's `/media` serves it
 * an unpublished asset only with a grant (`g=...`) the server issued to this editor.
 */

/** A grant by asset id; `query` is `null` for an id the space does not hold. */
const grants = reactive(new Map<string, { query: string | null; expires: number }>());
/** Ids waiting for the next request, by space. */
const wanted = new Map<string, Set<string>>();
/** Ids asked for and not answered yet. */
const asked = new Set<string>();
let flushing = false;

/** A grant this close to its end is renewed, so a URL does not expire while the frame loads. */
const RENEW_MS = 15 * 60_000;
/** How long an id the space does not hold is left alone. */
const MISSING_MS = 5 * 60_000;
/** The most ids one request asks for. */
const BATCH = 200;

function request(spaceId: string, assetId: string): void {
  if (asked.has(assetId)) return;
  asked.add(assetId);
  const ids = wanted.get(spaceId) ?? new Set<string>();
  ids.add(assetId);
  wanted.set(spaceId, ids);
  if (flushing) return;
  flushing = true;
  // After the render that asked, so one request covers every id it needed.
  queueMicrotask(() => void flush());
}

async function flush(): Promise<void> {
  const batches = [...wanted].map(([spaceId, ids]) => ({ spaceId, ids: [...ids] }));
  wanted.clear();
  flushing = false;
  for (const { spaceId, ids } of batches) {
    for (let start = 0; start < ids.length; start += BATCH) {
      const chunk = ids.slice(start, start + BATCH);
      try {
        const answer = await api.assets.grants({ spaceId, ids: chunk });
        const missing = Date.now() + MISSING_MS;
        for (const id of chunk) {
          const query = answer.grants[id];
          grants.set(
            id,
            query ? { query, expires: answer.expiresAt } : { query: null, expires: missing },
          );
        }
      } catch {
        // Left unknown: the next render asks again.
      } finally {
        for (const id of chunk) asked.delete(id);
      }
    }
  }
}

/**
 * The URL a page on another origin loads an asset's original from: the admin's media route
 * with a grant. `null` until the grant is known; reading it in a computed recomputes once it
 * is. An asset the space does not hold stays `null`.
 */
export function grantedMediaUrl(assetId: string, spaceId?: string | null): string | null {
  const grant = grants.get(assetId);
  const space = spaceId ?? useSpaceStore().currentId;
  // A grant is renewed ahead of its end; an id the space does not hold once it is due.
  const due = grant ? grant.expires - (grant.query ? RENEW_MS : 0) : 0;
  if (space && due <= Date.now()) request(space, assetId);
  if (!grant?.query || grant.expires <= Date.now()) return null;
  return `${window.location.origin}${mediaPath(assetId)}?${grant.query}`;
}

/** Forgets every grant; for tests. */
export function resetMediaGrants(): void {
  grants.clear();
  wanted.clear();
  asked.clear();
  flushing = false;
}
