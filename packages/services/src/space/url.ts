import { isHttpUrl, ManabloxError } from '@manablox/core';

/**
 * A space's frontend URL is http(s) or none: the admin links and frames it, so a
 * `javascript:` or `data:` URL would run in the admin's origin.
 */
export function assertSpaceUrl(
  url: string | null | undefined,
  path: Array<string | number> = ['url'],
): void {
  if (url == null || isHttpUrl(url)) return;
  throw ManabloxError.validation([{ key: 'space.url.httpOnly', path }], 'space.validation.failed');
}
