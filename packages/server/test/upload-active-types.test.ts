import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { DEFAULT_ALLOWED_MIME_TYPES } from '@manablox/core';
import { createTestDatabase, type TestDatabase } from '@manablox/db/testing';
import { builtinFieldTypes } from '@manablox/fields';
import type { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { bootstrap, type ManagementRuntime, requireManagement } from '../src/bootstrap.js';

/** Uploads a browser would run as a page on the API origin, and how originals are served. */

let db: TestDatabase;
let dir: string;
let api: ManagementRuntime;
let app: Hono;
let spaceId: string;
let apiKey: string;

const json = async (response: Response) => (await response.json()) as Record<string, any>;

const upload = async (bytes: Buffer, name: string, type: string) => {
  const form = new FormData();
  form.append('file', new File([new Uint8Array(bytes)], name, { type }));
  const encoded = new Response(form);
  return app.request(`/upload/${spaceId}`, {
    method: 'POST',
    headers: { 'x-api-key': apiKey, 'content-type': encoded.headers.get('content-type') ?? '' },
    body: await encoded.arrayBuffer(),
  });
};

const SANDBOX = "sandbox; default-src 'none'";
/** An uploaded original, as the uploader; it is not published. */
const served = (id: string) =>
  app.request(`/media/${id}/original`, { headers: { 'x-api-key': apiKey } });
const SVG = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(document.domain)</script></svg>',
);
/** A solid 8 x 8 RGB PNG. */
function png(): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(8, 0);
  header.writeUInt32BE(8, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(8 * 3, 0xc0)]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: 8 }, () => row)))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

beforeAll(async () => {
  db = await createTestDatabase('server_upload_active_types');
  dir = await mkdtemp(join(tmpdir(), 'manablox-upload-active-'));
  api = requireManagement(
    await bootstrap({
      database: { url: db.url },
      auth: { secret: 'upload-active-types-secret' },
      fieldTypes: builtinFieldTypes,
      logLevel: 'silent',
      storage: {
        driver: 'local',
        local: { path: join(dir, 'files') },
        allowedMimeTypes: [...DEFAULT_ALLOWED_MIME_TYPES],
      },
      server: { rateLimit: false, scopes: ['rpc', 'auth', 'uploads', 'media'] },
    }),
  );
  app = await createApp(api);
  const admin = await api.repos.users.create({
    name: 'Admin',
    email: 'admin@active-types.test',
    role: 'superadmin',
    passwordHash: 'x',
  });
  apiKey = (await api.apiKeys.issue(admin.id, 'uploads')).key;
  spaceId = (
    await api.repos.spaces.create({
      name: 'Active',
      machineName: 'active',
      url: 'https://active.test',
      defaultLocale: 'en',
      locales: ['en'],
    })
  ).id;
}, 60_000);

afterAll(async () => {
  await api?.shutdown();
  await db?.drop();
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe('SEC-P1-2 uploads a browser would run', () => {
  it('refuses HTML by default, however the type is written', async () => {
    const page = Buffer.from('<!doctype html><script>alert(document.domain)</script>');
    for (const type of ['text/html', 'Text/HTML; charset=utf-8', 'application/xhtml+xml']) {
      const response = await upload(page, 'page.html', type);
      expect(response.status, type).toBe(400);
      expect((await json(response)).error).toMatchObject({ key: 'asset.mimeType.notAllowed' });
    }
  });

  it('stores PNG bytes declared as HTML as a PNG, with its extension', async () => {
    const response = await upload(png(), 'evil.html', 'text/html');
    expect(response.status).toBe(201);
    const asset = await json(response);
    expect(asset.mimeType).toBe('image/png');
    expect(asset.filename).toMatch(/\.png$/);
    expect(asset.key).toMatch(/\.png$/);
  });

  it('stores an SVG and serves its original as a sandboxed download', async () => {
    const response = await upload(SVG, 'logo.svg', 'image/svg+xml');
    expect(response.status).toBe(201);
    const asset = await json(response);
    expect(asset.mimeType).toBe('image/svg+xml');

    const original = await served(asset.id);
    expect(original.status).toBe(200);
    expect(original.headers.get('content-type')).toBe('image/svg+xml');
    expect(original.headers.get('content-disposition')).toMatch(/^attachment; filename=/);
    expect(original.headers.get('content-security-policy')).toBe(SANDBOX);
    expect(original.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('shows raster images inline, still sandboxed', async () => {
    const asset = await json(await upload(png(), 'red.png', 'image/png'));
    const original = await served(asset.id);
    expect(original.headers.get('content-disposition')).toMatch(/^inline; filename=/);
    expect(original.headers.get('content-security-policy')).toBe(SANDBOX);
    expect(original.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('downloads plain text rather than showing it', async () => {
    const asset = await json(await upload(Buffer.from('notes'), 'notes.txt', 'text/plain'));
    const original = await served(asset.id);
    expect(original.headers.get('content-disposition')).toMatch(/^attachment; filename=/);
  });
});
