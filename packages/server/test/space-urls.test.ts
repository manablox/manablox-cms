import { createTestDatabase, type TestDatabase } from '@manablox/db/testing';
import { builtinFieldTypes } from '@manablox/fields';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootstrap, type ManagementRuntime, requireManagement } from '../src/bootstrap.js';
import { clearScriptSpaceUrls } from '../src/space-urls.js';

let db: TestDatabase;
let api: ManagementRuntime;

beforeAll(async () => {
  db = await createTestDatabase('server_space_urls');
  api = requireManagement(
    await bootstrap({
      database: { url: db.url },
      auth: { secret: 'space-urls-secret' },
      fieldTypes: builtinFieldTypes,
      contentTypes: [],
      logLevel: 'silent',
      server: { rateLimit: false, scopes: ['rpc'] },
    }),
  );
}, 60_000);

afterAll(async () => {
  await api?.shutdown();
  await db?.drop();
});

describe('SEC-P1-3 stored space URLs', () => {
  it('clears a script URL an older instance stored, audited, and leaves the rest alone', async () => {
    const space = (machineName: string, url: string | null) =>
      api.repos.spaces.create({ name: machineName, machineName, url });
    const script = await space('script', 'javascript:alert(document.domain)');
    const data = await space('data', 'data:text/html,<script>1</script>');
    const site = await space('site', 'https://site.test');
    const bare = await space('bare', null);

    expect(await clearScriptSpaceUrls(api)).toBe(2);
    expect((await api.repos.spaces.findById(script.id))?.url).toBeNull();
    expect((await api.repos.spaces.findById(data.id))?.url).toBeNull();
    expect((await api.repos.spaces.findById(site.id))?.url).toBe('https://site.test');
    expect((await api.repos.spaces.findById(bare.id))?.url).toBeNull();

    const audit = await api.repos.audit.page({ actions: ['space.update'], spaceId: script.id });
    expect(audit.items).toHaveLength(1);
    expect(audit.items[0]).toMatchObject({
      actorKind: 'system',
      changes: [{ path: 'url', from: 'javascript:alert(document.domain)', to: null }],
    });

    // Nothing left on the next start.
    expect(await clearScriptSpaceUrls(api)).toBe(0);
  });
});
