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
