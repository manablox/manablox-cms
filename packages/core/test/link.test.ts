import { describe, expect, it } from 'vitest';
import { httpHref, isHttpUrl } from '../src/link.js';

const SCRIPTED = [
  'javascript:alert(1)',
  'JavaScript:alert(1)',
  ' javascript:alert(1)',
  'java\tscript:alert(1)',
  'data:text/html,<script>alert(1)</script>',
  'vbscript:msgbox(1)',
  'file:///etc/passwd',
  '//evil.test/x',
  '/relative',
  'not a url',
  '',
];

describe('SEC-P1-3 http(s) addresses', () => {
  it('admit an absolute http or https URL only', () => {
    for (const url of ['http://localhost:3003', 'https://example.com/path?q=1', 'HTTPS://X.TEST']) {
      expect(isHttpUrl(url), url).toBe(true);
    }
    for (const url of SCRIPTED) expect(isHttpUrl(url), url).toBe(false);
  });

  it('give an href or a frame source only for such a URL', () => {
    expect(httpHref(' https://example.com/ ')).toBe('https://example.com/');
    for (const url of SCRIPTED) expect(httpHref(url), url).toBeNull();
    expect(httpHref(null)).toBeNull();
    expect(httpHref(undefined)).toBeNull();
    expect(httpHref(42)).toBeNull();
  });
});
