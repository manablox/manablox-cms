import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inlineScriptHashes } from '@manablox/core/csp';
import { afterEach, describe, expect, it } from 'vitest';
import { cspManifest } from '../csp-manifest.ts';

let dir = '';
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe('SEC-P1-7 admin build CSP manifest', () => {
  it('writes the hashes of the built index.html inline scripts to csp.json', async () => {
    dir = mkdtempSync(join(tmpdir(), 'manablox-csp-manifest-'));
    const html =
      '<script>(() => {})();</script><script type="importmap">{"imports":{}}</script>' +
      '<script type="module" src="/assets/index.js"></script>';
    const plugin = cspManifest();
    const writeBundle = plugin.writeBundle as (
      options: { dir: string },
      bundle: Record<string, unknown>,
    ) => Promise<void>;
    await writeBundle.call(
      {},
      { dir },
      { 'index.html': { type: 'asset', fileName: 'index.html', source: html } },
    );

    const manifest = JSON.parse(readFileSync(join(dir, 'csp.json'), 'utf8'));
    expect(manifest).toEqual({ scriptHashes: inlineScriptHashes(html) });
    expect(manifest.scriptHashes).toHaveLength(2);
  });
});
