import { ManabloxError } from '@manablox/core';
import { describe, expect, it } from 'vitest';
import { aiKeyContext, decryptSecret, encryptSecret, secretHint } from '../src/server/secrets.js';

const KEY = 'a secrets key, long enough to be one';
const provider = { spaceId: 'space-a', kind: 'anthropic', slug: '' };

describe('provider key storage', () => {
  it('round-trips a key for its provider', () => {
    const stored = encryptSecret('sk-ant-abc123', KEY, aiKeyContext(provider));
    expect(stored).not.toContain('sk-ant');
    expect(decryptSecret(stored, KEY, aiKeyContext(provider))).toBe('sk-ant-abc123');
  });

  it('SEC-L4 refuses a key copied to another space, kind or slug', () => {
    const stored = encryptSecret('sk-ant-abc123', KEY, aiKeyContext(provider));
    for (const other of [
      { ...provider, spaceId: 'space-b' },
      { ...provider, kind: 'openai' },
      { ...provider, kind: 'custom', slug: 'local' },
    ]) {
      expect(() => decryptSecret(stored, KEY, aiKeyContext(other))).toThrow(ManabloxError);
    }
  });

  it('hints at a key by its last four characters', () => {
    expect(secretHint('sk-ant-api03-xyz789')).toBe('z789');
  });
});
