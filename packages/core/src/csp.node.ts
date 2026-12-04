import { createHash } from 'node:crypto';

/**
 * CSP sources (`'sha256-…'`) for the inline scripts of an HTML page, such as the admin's import
 * map and theme script; scripts with `src` are left to `'self'`. The server hashes the admin
 * page it serves; the admin build writes the same list to `csp.json` for its nginx image.
 * Its own entry (`@manablox/core/csp`) imports nothing else, so Node loads it as it is.
 */
export function inlineScriptHashes(html: string): string[] {
  return [...html.matchAll(/<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(
    (match) =>
      `'sha256-${createHash('sha256')
        .update(match[1] ?? '')
        .digest('base64')}'`,
  );
}
