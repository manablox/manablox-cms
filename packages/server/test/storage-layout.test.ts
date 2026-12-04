import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { auditExportKey, fileKey, SNAPSHOT_PREFIX, TRASH_PREFIX } from '@manablox/services';
import { LocalStorageDriver } from '@manablox/storage';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { movePrivateObjects } from '../src/storage-layout.js';

/** Private objects live under `private/`, apart from the assets a public storage URL may serve. */

let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'manablox-storage-layout-'));
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const SPACE = '11111111-1111-4111-8111-111111111111';

/** Repositories enough for the move: instance meta in memory, locks run in place. */
function repos() {
  const meta = new Map<string, unknown>();
  return {
    instanceMeta: {
      get: async (key: string) => meta.get(key) ?? null,
      set: async (key: string, value: unknown) => void meta.set(key, value),
    },
    locks: { withLock: <T>(_name: string, fn: () => Promise<T>) => fn() },
  };
}

describe('M13 storage layout', () => {
  it('writes snapshots, deleted files, import staging and audit exports under private/', () => {
    expect(SNAPSHOT_PREFIX).toBe('private/snapshots/');
    expect(TRASH_PREFIX).toBe('private/trash/');
    expect(fileKey(SPACE, '2026-12-04T10-00-00-000Z')).toMatch(/^private\/snapshots\//);
    expect(auditExportKey(SPACE, [])).toMatch(/^private\/audit-exports\//);
  });

  it('moves the private objects of an older instance once, leaving assets alone', async () => {
    const storage = new LocalStorageDriver({ path: join(dir, 'move') });
    const plain = { contentType: 'application/octet-stream' };
    const legacy = [
      `snapshots/${SPACE}/2026-12-01T00-00-00-000Z.json.gz`,
      `snapshots/${SPACE}/2026-12-01T00-00-00-000Z.manifest.json`,
      'trash/2026-12-01/asset.json',
      'imports/run-1/space.json',
      'imports/run-1/files/a.png',
      'audit-exports/instance/2026.ndjson.gz',
    ];
    const assets = [`${SPACE}/2026/01/photo-abc123.png`, `assets/${SPACE}/2026/12/new-0f.png`];
    for (const key of [...legacy, ...assets]) await storage.put(key, Buffer.from(key), plain);
    const info = vi.fn();
    const runtime = { repos: repos(), storage, manablox: { logger: { info, warn: vi.fn() } } };

    expect(await movePrivateObjects(runtime as never)).toBe(legacy.length);
    for (const key of legacy) {
      expect(await storage.exists(key), key).toBe(false);
      expect((await storage.get(`private/${key}`)).toString()).toBe(key);
    }
    for (const key of assets) expect((await storage.get(key)).toString()).toBe(key);
    expect(info).toHaveBeenCalledOnce();

    // Done once: a later start finds nothing to move, even a stray object.
    await storage.put('snapshots/stray.json', Buffer.from('x'), plain);
    expect(await movePrivateObjects(runtime as never)).toBe(0);
    expect(await storage.exists('snapshots/stray.json')).toBe(true);
  });
});
