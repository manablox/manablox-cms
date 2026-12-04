import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { inlineScriptHashes } from '@manablox/core/csp';
import type { Plugin } from 'vite';

/**
 * Writes `csp.json` (`{ scriptHashes }`) next to the built `index.html`: the CSP hashes of its
 * inline scripts (theme, import map). The nginx image builds its enforced policy from it when
 * it starts (`docker/nginx-security-headers.sh`); `@manablox/server` hashes the page itself.
 */
export function cspManifest(): Plugin {
  return {
    name: 'manablox:csp-manifest',
    apply: 'build',
    async writeBundle(options, bundle) {
      const page = bundle['index.html'];
      if (!options.dir || page?.type !== 'asset') return;
      const html =
        typeof page.source === 'string' ? page.source : Buffer.from(page.source).toString('utf8');
      const manifest = { scriptHashes: inlineScriptHashes(html) };
      await writeFile(join(options.dir, 'csp.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    },
  };
}
