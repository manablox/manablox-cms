import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { policy } from '../src/middleware/csp.js';

/** The admin image's entrypoint step that writes nginx's security header snippet. */
const SCRIPT = fileURLToPath(new URL('../../../docker/nginx-security-headers.sh', import.meta.url));
const HASHES = ["'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='", "'sha256-B+/b='"];

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function run(env: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'manablox-nginx-'));
  dirs.push(dir);
  const manifest = join(dir, 'csp.json');
  const snippet = join(dir, 'security-headers.conf');
  writeFileSync(manifest, JSON.stringify({ scriptHashes: HASHES }));
  const result = spawnSync('sh', [SCRIPT], {
    env: {
      PATH: process.env.PATH ?? '',
      CSP_MANIFEST: manifest,
      SECURITY_HEADERS_FILE: snippet,
      ...env,
    },
    encoding: 'utf8',
  });
  const text = result.status === 0 ? readFileSync(snippet, 'utf8') : '';
  const header = (name: string) =>
    new RegExp(`^add_header ${name} "([^"]*)" always;$`, 'm').exec(text)?.[1] ?? null;
  return { status: result.status, stderr: result.stderr, header };
}

const enforced = { enabled: true, reportOnly: false };

describe('SEC-P1-7 admin image security headers', () => {
  it('sends the same policy as the API by default', () => {
    const { status, header } = run();
    expect(status).toBe(0);
    expect(header('Content-Security-Policy')).toBe(
      policy({ ...enforced, frameSrc: ['*'], imgSrc: ['*'], connectSrc: [] }, HASHES),
    );
  });

  it('narrows to the origins the environment names, as the API config does', () => {
    const { header } = run({
      CSP_FRAME_SRC: 'https://site.example, https://other.example',
      CSP_IMG_SRC: 'https://cdn.example',
      CSP_CONNECT_SRC: 'https://api.example',
    });
    expect(header('Content-Security-Policy')).toBe(
      policy(
        {
          ...enforced,
          frameSrc: ['https://site.example', 'https://other.example'],
          imgSrc: ['https://cdn.example'],
          connectSrc: ['https://api.example'],
        },
        HASHES,
      ),
    );
  });

  it('sets the other headers the admin needs', () => {
    const { header } = run();
    expect(header('X-Frame-Options')).toBe('DENY');
    expect(header('X-Content-Type-Options')).toBe('nosniff');
    expect(header('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
    expect(header('Permissions-Policy')).toContain('camera=()');
  });

  it.each([
    ['a quote', 'https://x.example" always; add_header X-Evil "1'],
    ['a semicolon', "https://x.example; script-src 'unsafe-inline'"],
    ['a newline', 'https://x.example\nadd_header X-Evil 1'],
  ])('refuses a source with %s', (_name, value) => {
    const { status, stderr } = run({ CSP_FRAME_SRC: value });
    expect(status).not.toBe(0);
    expect(stderr).toContain('CSP_FRAME_SRC');
  });

  it('refuses to start without the build manifest', () => {
    const result = spawnSync('sh', [SCRIPT], {
      env: {
        PATH: process.env.PATH ?? '',
        CSP_MANIFEST: '/nonexistent/csp.json',
        SECURITY_HEADERS_FILE: join(tmpdir(), 'unused.conf'),
      },
      encoding: 'utf8',
    });
    expect(result.status).not.toBe(0);
  });
});
