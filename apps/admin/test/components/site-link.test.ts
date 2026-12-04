import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RouteLocationNormalizedLoaded } from 'vue-router';

const current = vi.hoisted(() => ({ route: null as RouteLocationNormalizedLoaded | null }));
const spaceStore = vi.hoisted(() => ({
  spaces: [] as Array<{ id: string; name: string; locales: string[]; url: string | null }>,
  currentId: 'space-1' as string | null,
  current: null as { id: string; name: string; locales: string[]; url: string | null } | null,
  locale: 'en',
}));

vi.mock('vue-router', async (original) => ({
  ...(await original<typeof import('vue-router')>()),
  useRoute: () => current.route,
}));
vi.mock('@manablox/admin-sdk/stores/space', () => ({ useSpaceStore: () => spaceStore }));

import Topbar from '~/components/Topbar.vue';
import { router } from '~/router';

function topbar(url: string | null) {
  const space = { id: 'space-1', name: 'Site', locales: ['en'], url };
  spaceStore.spaces = [space];
  spaceStore.current = space;
  current.route = router.resolve('/') as unknown as RouteLocationNormalizedLoaded;
  return mount(Topbar, {
    global: {
      plugins: [[VueQueryPlugin, { queryClient: new QueryClient() }]],
      stubs: {
        Icon: true,
        NotificationBell: true,
        AdminLinksMenu: true,
        PluginSlot: true,
        SegmentedControl: true,
        RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' },
      },
    },
  });
}

beforeEach(() => {
  setActivePinia(createPinia());
});

describe('SEC-P1-3 the top bar site link', () => {
  it('links an http(s) space URL', () => {
    const link = topbar('https://site.test').find('a[aria-label="Visit site"]');
    expect(link.attributes('href')).toBe('https://site.test');
  });

  it('shows no link for a script URL', () => {
    for (const url of ['javascript:alert(document.domain)', 'data:text/html,x', 'vbscript:x']) {
      expect(topbar(url).find('a[aria-label="Visit site"]').exists(), url).toBe(false);
    }
  });
});
