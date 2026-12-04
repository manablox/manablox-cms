import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { adminRoutes } from '../src/routes/admin.js';
import { tempDirs } from './helpers/temp-dir.js';

/** The admin serves its build from a fixed list; request paths never grow a cache or hit the disk. */

const reads = vi.hoisted(() => ({ paths: [] as string[] }));

vi.mock('../src/routes/admin-files.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/routes/admin-files.js')>();
  return {
    ...actual,
    diskFile: async (path: string) => {
      reads.paths.push(path);
      return actual.diskFile(path);
    },
  };
});

const tempDir = tempDirs('manablox-admin-cache-');

function builtAdmin(): string {
  const dir = tempDir();
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'index.html'), '<!doctype html><html><head></head><body></body></html>');
  writeFileSync(join(dir, 'assets', 'index-abc123.js'), 'console.log(1)');
  writeFileSync(join(dir, 'secret.txt.gz'), 'not a build file');
  return dir;
}

beforeEach(() => {
  reads.paths = [];
});

describe('SEC-P0-5 admin build files', () => {
  it('reads one file once, however its path is spelled', async () => {
    const app = new Hono().route('/', adminRoutes(builtAdmin()));
    const variants = Array.from({ length: 1000 }, (_, i) =>
      i % 4 === 0
        ? `/assets${'/'.repeat((i % 50) + 1)}index-abc123.js`
        : i % 4 === 1
          ? `/assets/${'./'.repeat(i % 50)}index-abc123.js`
          : i % 4 === 2
            ? `/assets/x${i}/../index-abc123.js`
            : '/assets/index-abc123%2Ejs',
    );
    for (const path of variants) {
      const res = await app.request(path);
      expect(res.status, path).toBe(200);
    }
    expect(reads.paths).toHaveLength(1);
  });

  it('never goes to the disk for a path the build does not have', async () => {
    const app = new Hono().route('/', adminRoutes(builtAdmin()));
    for (let i = 0; i < 1000; i++) {
      const res = await app.request(`/assets/missing-${i}.js`);
      expect(res.status).toBe(404);
    }
    for (const path of [
      '/../../../../etc/passwd',
      '/assets/..%2F..%2F..%2Fetc%2Fpasswd',
      '/%2e%2e/%2e%2e/etc/passwd',
      '/secret.txt.gz',
      '/assets/',
      '/%E0%A4%A',
    ]) {
      const res = await app.request(path);
      expect(res.status, path).toBe(404);
    }
    expect(reads.paths).toEqual([]);
  });

  it('lists the build again when index.html changes', async () => {
    const dir = builtAdmin();
    const app = new Hono().route('/', adminRoutes(dir));
    await app.request('/', { headers: { accept: 'text/html' } });
    expect((await app.request('/assets/next-def456.js')).status).toBe(404);

    writeFileSync(join(dir, 'assets', 'next-def456.js'), 'console.log(2)');
    writeFileSync(
      join(dir, 'index.html'),
      '<!doctype html><html><head></head><body>2</body></html>',
    );
    const later = new Date(Date.now() + 5000);
    utimesSync(join(dir, 'index.html'), later, later);
    await app.request('/', { headers: { accept: 'text/html' } });

    expect((await app.request('/assets/next-def456.js')).status).toBe(200);
  });
});
