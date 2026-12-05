import { sameSignature, signFor } from '@manablox/core/node';

export interface TransformRequest {
  assetId: string;
  preset: string;
  format: string;
}

/**
 * Signs a transform so only CMS-issued resize URLs are honoured, under a key derived for this
 * purpose alone.
 */
export function signTransform(secret: string, request: TransformRequest): string {
  return signFor(
    secret,
    'manablox:media-transform',
    `${request.assetId}:${request.preset}:${request.format}`,
  ).slice(0, 32);
}

export function verifyTransform(
  secret: string,
  request: TransformRequest,
  signature: string,
): boolean {
  return sameSignature(signTransform(secret, request), signature);
}

export function transformPath(request: TransformRequest, signature: string): string {
  return `/media/${request.assetId}/${request.preset}.${request.format}?s=${signature}`;
}

/** The query parameter a media grant travels in. */
export const MEDIA_GRANT_PARAM = 'g';

/** How long a grant lasts at least; it ends on the next full hour after that. */
export const MEDIA_GRANT_SECONDS = 4 * 60 * 60;

/**
 * A grant: lets a page without the caller's session, such as a canvas or a preview on another
 * origin, load one unpublished asset until `expires` (Unix seconds). `<expires>.<signature>`.
 */
export function signGrant(secret: string, assetId: string, expires: number): string {
  const signature = signFor(secret, 'manablox:media-grant', `${assetId}:${expires}`).slice(0, 32);
  return `${expires.toString(36)}.${signature}`;
}

/** Whether `token` grants `assetId` at `now` (milliseconds). */
export function verifyGrant(
  secret: string,
  assetId: string,
  token: string,
  now = Date.now(),
): boolean {
  const match = /^([0-9a-z]{1,10})\.([\w-]{32})$/.exec(token);
  if (!match) return false;
  const expires = Number.parseInt(match[1] as string, 36);
  if (expires * 1000 <= now) return false;
  return sameSignature(signGrant(secret, assetId, expires), token);
}

/**
 * When a grant issued at `now` (milliseconds) ends: rounded up to the hour, so the URLs of one
 * hour are the same and stay cached.
 */
export function grantExpiry(now = Date.now()): number {
  const hour = 60 * 60;
  return Math.ceil((Math.floor(now / 1000) + MEDIA_GRANT_SECONDS) / hour) * hour;
}
