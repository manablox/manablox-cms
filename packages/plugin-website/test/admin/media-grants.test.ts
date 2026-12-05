import { afterEach, describe, expect, it, vi } from 'vitest';
import { computed } from 'vue';

const grants = vi.hoisted(() =>
  vi.fn(async ({ ids }: { spaceId: string; ids: string[] }) => ({
    grants: Object.fromEntries(ids.filter((id) => id !== 'gone').map((id) => [id, `g=t-${id}`])),
    expiresAt: Date.now() + 4 * 3600_000,
  })),
);
vi.mock('@manablox/admin-sdk', async (original) => ({
  ...(await original<typeof import('@manablox/admin-sdk')>()),
  api: { assets: { grants } },
  useSpaceStore: () => ({ currentId: 's1' }),
}));

import { grantedMediaUrl, resetMediaGrants } from '../../src/admin/useMediaGrants';

afterEach(() => {
  resetMediaGrants();
  grants.mockClear();
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('SEC-L8 canvas media grants', () => {
  it('links an image only once its grant is known, asking once for all of a render', async () => {
    const urls = computed(() => ['a1', 'a2', 'gone'].map((id) => grantedMediaUrl(id)));
    expect(urls.value).toEqual([null, null, null]);
    await settle();

    expect(grants).toHaveBeenCalledTimes(1);
    expect(grants).toHaveBeenCalledWith({ spaceId: 's1', ids: ['a1', 'a2', 'gone'] });
    const origin = window.location.origin;
    expect(urls.value).toEqual([
      `${origin}/media/a1/original?g=t-a1`,
      `${origin}/media/a2/original?g=t-a2`,
      null,
    ]);

    // Known, and an asset the space does not hold, are not asked for again.
    grantedMediaUrl('a1');
    grantedMediaUrl('gone');
    await settle();
    expect(grants).toHaveBeenCalledTimes(1);
  });

  it('renews a grant close to its end and keeps the old one until then', async () => {
    grants.mockImplementationOnce(async ({ ids }) => ({
      grants: Object.fromEntries(ids.map((id) => [id, `g=old-${id}`])),
      expiresAt: Date.now() + 5 * 60_000,
    }));
    grantedMediaUrl('a1');
    await settle();
    expect(grantedMediaUrl('a1')).toContain('g=old-a1');
    await settle();
    expect(grants).toHaveBeenCalledTimes(2);
    expect(grantedMediaUrl('a1')).toContain('g=t-a1');
  });
});
