import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { inlineScriptHashes } from '../src/csp.node.js';

const sha = (text: string) => `'sha256-${createHash('sha256').update(text).digest('base64')}'`;

describe('SEC-P1-7 inline script hashes', () => {
  it('hashes each inline script as the browser does, and skips external ones', () => {
    const theme = '\n      (() => document.documentElement.classList.add("dark"))();\n    ';
    const map = '{"imports":{"vue":"/assets/shared-vue.js"}}';
    const html = [
      '<!doctype html><head>',
      `<script>${theme}</script>`,
      `<script type="importmap">${map}</script>`,
      '<script type="module" crossorigin src="/assets/index.js"></script>',
      '</head>',
    ].join('\n');
    expect(inlineScriptHashes(html)).toEqual([sha(theme), sha(map)]);
  });

  it('has nothing to allow in a page without inline scripts', () => {
    expect(inlineScriptHashes('<!doctype html><div id="app"></div>')).toEqual([]);
  });
});
