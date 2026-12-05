import { ManabloxError } from '@manablox/core';
import type { Context, MiddlewareHandler } from 'hono';
import { errorResponse } from '../errors.js';

/**
 * Refuses a request body past `maxBytes` with 413 `request.body.tooLarge`: at once when the
 * declared `content-length` is larger, else once the counted stream passes it. The stream is
 * read as the handler asks, so nothing past the limit is buffered; the 413 replaces whatever
 * the handler made of the cut-off body.
 */
export function requestBodyLimit(maxBytes: number): MiddlewareHandler {
  const refuse = (c: Context) =>
    errorResponse(c, ManabloxError.tooLarge('request.body.tooLarge', { max: maxBytes }));

  return async (c, next) => {
    const body = c.req.raw.body;
    if (!body) return next();
    if (Number(c.req.header('content-length') ?? 0) > maxBytes) return refuse(c);

    let size = 0;
    let over = false;
    const counted = body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          size += chunk.byteLength;
          if (size > maxBytes) {
            over = true;
            controller.error(ManabloxError.tooLarge('request.body.tooLarge', { max: maxBytes }));
            return;
          }
          controller.enqueue(chunk);
        },
      }),
    );
    c.req.raw = new Request(c.req.raw, { body: counted, duplex: 'half' } as RequestInit);
    await next();
    if (over) c.res = refuse(c);
  };
}
