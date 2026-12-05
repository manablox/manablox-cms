import { ManabloxError } from '@manablox/core';
import type { MiddlewareHandler } from 'hono';
import { errorResponse } from '../errors.js';

/** Methods that change nothing. */
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** The origins of `urls`; entries that are not URLs are left out. */
export function originsOf(urls: Iterable<string>): Set<string> {
  const origins = new Set<string>();
  for (const url of urls) {
    if (URL.canParse(url)) origins.add(new URL(url).origin);
  }
  return origins;
}

/**
 * Refuses a state-changing request a browser sent with its cookies from another site: it
 * needs an `Origin` among `origins`, or `Sec-Fetch-Site: same-origin` when it sends none.
 * SameSite=Lax alone lets a sibling subdomain through. A request with an API key or a bearer
 * token, or without cookies, carries no ambient credentials and passes; a page on another
 * site cannot add those headers without a CORS preflight.
 */
export function crossSiteGuard(origins: ReadonlySet<string>): MiddlewareHandler {
  return async (c, next) => {
    if (SAFE_METHODS.has(c.req.method) || !c.req.header('cookie')) return next();
    if (c.req.header('x-api-key') || c.req.header('authorization')) return next();
    const origin = c.req.header('origin');
    const allowed =
      origin === undefined ? c.req.header('sec-fetch-site') === 'same-origin' : origins.has(origin);
    if (!allowed) return errorResponse(c, ManabloxError.forbidden('request.crossSite'));
    return next();
  };
}
