import type { Readable } from 'node:stream';
import { can } from '@manablox/auth';
import { ManabloxError } from '@manablox/core';
import type { AssetRow } from '@manablox/db';
import { assetMaxAge, IMMUTABLE_MAX_AGE, isAvailable, MEDIA_GRANT_PARAM } from '@manablox/media';
import { isMissingObject } from '@manablox/storage';
import { type Context, Hono } from 'hono';
import type { Runtime } from '../bootstrap.js';
import { errorResponse, notFoundResponse } from '../errors.js';
import { matchesEtag } from '../middleware/delivery-cache.js';
import { principalOnDemand } from '../middleware/principal.js';
import { served } from '../middleware/served.js';
import { usageRefusal } from '../middleware/usage-gate.js';

declare module 'hono' {
  interface ContextVariableMap {
    /** The space a media request was served within, when it names one. */
    mediaSpaceId?: string | null;
    /** The asset a media request served. */
    mediaAssetId?: string;
  }
}

export interface MediaRouteOptions {
  /** Restricts lookups to one space (public instance). */
  spaceId?: string | null;
  /** Requires the asset to be used by a published document and inside its availability window. */
  publishedOnly?: boolean;
  /** Per request, for a multi-space instance: the space it may read; `null` answers 404. */
  scope?: (c: Context) => Promise<MediaScope | null>;
  /**
   * Lets an asset through that no published document uses, for this request alone: on a
   * management instance, a grant or a caller who may read it (`editorMediaAccess`). Other
   * assets get the published check of `publishedOnly`.
   */
  unpublished?: (c: Context, asset: AssetRow) => Promise<boolean>;
}

/**
 * How an answer may be cached: `public` by shared caches, `no-store` nowhere, `private` by the
 * caller's browser alone (an editor's view of an unpublished asset).
 */
type MediaCache = 'public' | 'no-store' | 'private';

/** How long a browser keeps an editor's copy of an unpublished asset. */
const PRIVATE_MAX_AGE = 60 * 60;

/**
 * A management instance's check for an unpublished asset: a live grant for it in the `g`
 * query, or a caller (session or API key) with `asset:read` in one of the asset's spaces.
 */
export function editorMediaAccess(runtime: Runtime) {
  return async (c: Context, asset: AssetRow): Promise<boolean> => {
    if (runtime.media.verifyGrant(asset.id, c.req.query(MEDIA_GRANT_PARAM))) return true;
    const caller = await principalOnDemand(runtime, c);
    if (!caller) return false;
    const spaceIds = (await runtime.media.spaceIdsOf([asset.id])).get(asset.id) ?? [];
    return spaceIds.some((spaceId) => can(caller, spaceId, 'asset:read'));
  };
}

export interface MediaScope {
  spaceId: string;
  /** A staging environment whose published documents make an asset public too. */
  stagingId?: string | null | undefined;
  /**
   * Lets an asset through that no published document uses: `true` for public use (a design's
   * font), `'private'` for one only this request may see (a share preview's draft asset).
   */
  allows?: (asset: AssetRow) => Promise<boolean | 'private'>;
  /** Every answer stays out of shared caches, e.g. on a password-protected site. */
  private?: boolean | undefined;
}

/** Serves originals and derivatives; variants are generated on first request and cached in storage. */
export function mediaRoutes(runtime: Runtime, options: MediaRouteOptions = {}): Hono {
  const app = new Hono();
  const spaceId = options.spaceId ?? null;

  /** Applies the published check and the scope's restrictions, and says how to cache. */
  const findAsset = async (
    c: Context,
    assetId: string,
  ): Promise<{ asset: AssetRow; cache: MediaCache } | null> => {
    const scope = options.scope ? await options.scope(c) : undefined;
    if (scope === null) return null;
    // Staging answers stay out of shared caches, so an unpublish there takes effect.
    const shared = scope?.private !== true && !scope?.stagingId;
    const within = scope?.spaceId ?? spaceId;
    c.set('mediaSpaceId', within);
    // A space is hidden until its import finished.
    if (within && !(await runtime.spaces.isReady(within))) return null;
    const asset = await runtime.repos.assets.findById(assetId, within);
    if (!asset) return null;
    c.set('mediaAssetId', asset.id);
    const shareable: MediaCache = shared ? 'public' : 'no-store';
    if (!options.publishedOnly && !options.unpublished) return { asset, cache: shareable };
    // Checked per request; assets have no published state of their own.
    const available = isAvailable(asset);
    if (available) {
      const reachable = await runtime.repos.assetUsages.filterPublished(
        [asset.id],
        scope?.stagingId,
      );
      if (reachable.has(asset.id)) return { asset, cache: shareable };
      const allowed = (await scope?.allows?.(asset)) ?? false;
      if (allowed) return { asset, cache: allowed === 'private' ? 'no-store' : shareable };
    }
    // Unpublished or outside its window: an editor's own view.
    if (await options.unpublished?.(c, asset)) return { asset, cache: 'private' };
    return null;
  };

  /** Media within a space whose bandwidth is used up is refused. */
  const bandwidthRefusal = (c: Context) =>
    usageRefusal(c, runtime.manablox, c.get('mediaSpaceId'), ['bandwidthBytes']);

  app.use(
    '/media/*',
    served(runtime.manablox, {
      surface: () => 'media',
      // Without a space in the request, the asset's owning space.
      spaceId: async (c) => {
        const within = c.get('mediaSpaceId') ?? spaceId;
        if (within) return within;
        const assetId = c.get('mediaAssetId');
        return assetId ? runtime.media.owningSpace(assetId) : null;
      },
    }),
  );

  app.get('/media/:assetId/original', async (c) => {
    const assetId = c.req.param('assetId');
    const found = await findAsset(c, assetId);
    if (!found)
      return notFoundResponse(c, ManabloxError.notFound('asset.notFound', { id: assetId }));
    const refused = await bandwidthRefusal(c);
    if (refused) return refused;
    const { asset } = found;

    return original(c, runtime, asset, cacheControl(found));
  });

  app.get('/media/:assetId/:variant', async (c) => {
    const assetId = c.req.param('assetId');
    const variant = c.req.param('variant');

    const dot = variant.lastIndexOf('.');
    const preset = dot > 0 ? variant.slice(0, dot) : variant;
    const format = dot > 0 ? variant.slice(dot + 1) : 'webp';

    // Unsigned transforms would allow resize amplification.
    if (!runtime.media.verify(assetId, preset, format, c.req.query('s'))) {
      return errorResponse(c, ManabloxError.forbidden('media.signature.invalid'));
    }

    const found = await findAsset(c, assetId);
    if (!found)
      return notFoundResponse(c, ManabloxError.notFound('asset.notFound', { id: assetId }));
    const refused = await bandwidthRefusal(c);
    if (refused) return refused;
    const { asset } = found;

    const derived = await withFile(c, runtime, asset, () =>
      runtime.media.derive(asset, preset, format),
    );
    if (derived instanceof Response) return derived;
    const { body, contentType } = derived;

    return new Response(new Uint8Array(body), {
      headers: {
        'content-type': contentType,
        'content-length': String(body.byteLength),
        'cache-control': cacheControl(found),
        ...SANDBOXED,
      },
    });
  });

  return app;
}

/**
 * Media never runs as a page of this origin: sandboxed with nothing to load, and typed as
 * stored. An SVG or text file opened directly cannot reach the admin's session.
 */
const SANDBOXED = {
  'content-security-policy': "sandbox; default-src 'none'",
  'x-content-type-options': 'nosniff',
} as const;

/** Raster formats a browser shows; SVG is markup, so it is downloaded. */
const RASTER_IMAGES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/heic',
  'image/heif',
  'image/bmp',
  'image/tiff',
  'image/x-icon',
  'image/vnd.microsoft.icon',
]);

/** Whether an original opens in the browser: raster images, video, audio and PDF. */
function showsInline(mimeType: string): boolean {
  return (
    RASTER_IMAGES.has(mimeType) ||
    mimeType.startsWith('video/') ||
    mimeType.startsWith('audio/') ||
    mimeType === 'application/pdf'
  );
}

/** A single `bytes=` range of an object of `size` bytes; `null` for none, `'invalid'` past it. */
function byteRange(
  header: string | undefined,
  size: number,
): { start: number; end: number } | null | 'invalid' {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? '');
  // Several ranges or another unit: the whole object, which a client must accept.
  if (!match || (match[1] === '' && match[2] === '')) return null;
  if (match[1] === '') {
    const suffix = Number(match[2]);
    if (suffix === 0) return 'invalid';
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(match[1]);
  const end = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1);
  if (start >= size || end < start) return 'invalid';
  return { start, end };
}

/**
 * An original, streamed from storage: never held in memory, `Range` answered with 206, and
 * an ETag from the upload's checksum for conditional requests. Sandboxed; what is not media a
 * browser shows is a download.
 */
async function original(
  c: Context,
  runtime: Runtime,
  asset: AssetRow,
  cacheControl: string,
): Promise<Response> {
  const etag = asset.checksum ? `"${asset.checksum}"` : null;
  const disposition = showsInline(asset.mimeType) ? 'inline' : 'attachment';
  const headers: Record<string, string> = {
    'content-type': asset.mimeType,
    'cache-control': cacheControl,
    'content-disposition': `${disposition}; filename="${encodeURIComponent(asset.filename)}"`,
    'accept-ranges': 'bytes',
    ...SANDBOXED,
    ...(etag ? { etag } : {}),
  };
  if (etag && matchesEtag(c.req.header('if-none-match'), etag)) {
    return new Response(null, { status: 304, headers: { etag, 'cache-control': cacheControl } });
  }
  const size = asset.size;
  // A range applies only while the client's copy is the current one.
  const ifRange = c.req.header('if-range');
  const range =
    ifRange === undefined || (etag !== null && ifRange.trim() === etag)
      ? byteRange(c.req.header('range'), size)
      : null;
  if (range === 'invalid') {
    return new Response(null, {
      status: 416,
      headers: { 'content-range': `bytes */${size}`, 'cache-control': cacheControl },
    });
  }
  const body = await withFile(c, runtime, asset, async () =>
    startedStream(await runtime.storage.stream(asset.key, range ?? undefined)),
  );
  if (body instanceof Response) return body;
  if (!range) {
    return new Response(body, { headers: { ...headers, 'content-length': String(size) } });
  }
  return new Response(body, {
    status: 206,
    headers: {
      ...headers,
      'content-length': String(range.end - range.start + 1),
      'content-range': `bytes ${range.start}-${range.end}/${size}`,
    },
  });
}

/**
 * What `read` gets from the asset's file, or 404 when the file is not in storage: an imported
 * row whose file stayed behind, or one deleted from the bucket.
 */
async function withFile<T>(
  c: Context,
  runtime: Runtime,
  asset: AssetRow,
  read: () => Promise<T>,
): Promise<T | Response> {
  try {
    return await read();
  } catch (error) {
    if (!isMissingObject(error)) throw error;
    runtime.manablox.logger.warn({ assetId: asset.id, key: asset.key }, 'asset file missing');
    return notFoundResponse(c, ManabloxError.notFound('asset.notFound', { id: asset.id }));
  }
}

/**
 * The stream as a web stream once its first chunk is read, so a missing object fails before
 * the response starts rather than cutting it off.
 */
async function startedStream(stream: Readable): Promise<ReadableStream<Uint8Array>> {
  const chunks = stream[Symbol.asyncIterator]();
  const first = await chunks.next();
  return new ReadableStream<Uint8Array>(
    {
      start(controller) {
        if (first.done) controller.close();
        else controller.enqueue(bytesOf(first.value));
      },
      async pull(controller) {
        const next = await chunks.next();
        if (next.done) controller.close();
        else controller.enqueue(bytesOf(next.value));
      },
      async cancel() {
        stream.destroy();
      },
    },
    { highWaterMark: 0 },
  );
}

/** A chunk as bytes, without copying a Buffer. */
function bytesOf(chunk: unknown): Uint8Array {
  if (typeof chunk === 'string') return new TextEncoder().encode(chunk);
  const view = chunk as Uint8Array;
  return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
}

/** Immutable for a year, unless a scheduled takedown needs a shorter max-age or it is private. */
function cacheControl({ asset, cache }: { asset: AssetRow; cache: MediaCache }): string {
  if (cache === 'no-store') return 'private, no-store';
  if (cache === 'private') return `private, max-age=${PRIVATE_MAX_AGE}`;
  const maxAge = assetMaxAge(asset);
  return maxAge >= IMMUTABLE_MAX_AGE
    ? `public, max-age=${IMMUTABLE_MAX_AGE}, immutable`
    : `public, max-age=${maxAge}`;
}
