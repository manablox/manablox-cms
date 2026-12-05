import { flushPromises, mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { defineComponent } from 'vue';

const api = vi.hoisted(() => ({
  credentials: {
    create: vi.fn((input: { name: string }) => Promise.resolve({ ...input, id: 'c1' })),
    update: vi.fn((input: { name: string }) => Promise.resolve(input)),
  },
}));
vi.mock('@manablox/admin-sdk/lib/api', () => ({ api }));

import CredentialDialog from '@manablox/admin-sdk/features/credentials/components/CredentialDialog.vue';

const Dialog = defineComponent({
  setup(_props, { slots, expose }) {
    expose({ requestClose: () => {} });
    return () => [slots.default?.({ close: () => {} }), slots.footer?.({ close: () => {} })];
  },
});

const mountDialog = (props: Partial<InstanceType<typeof CredentialDialog>['$props']>) =>
  mount(CredentialDialog, {
    props: { spaceId: 's1', credential: null, ...props },
    global: { stubs: { Dialog } },
  });

describe('SEC-M20 a headers credential in the dialog', () => {
  it('adds headers as masked rows', async () => {
    const wrapper = mountDialog({ credential: null, kinds: ['headers'] });
    await wrapper.find('input').setValue('Partner');
    const [name, value] = wrapper.findAll('input.mb-input-mono');
    await name?.setValue('X-Api-Key');
    await value?.setValue('k-123');
    expect(value?.attributes('type')).toBe('password');
    await wrapper.find('form').trigger('submit');
    await flushPromises();
    expect(api.credentials.create).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'headers', data: { 'X-Api-Key': 'k-123' } }),
    );
  });

  it('shows stored names, keeps an empty value and drops a removed row', async () => {
    const wrapper = mountDialog({
      credential: {
        id: 'c1',
        name: 'Partner',
        slug: 'partner',
        kind: 'headers',
        provider: '',
        data: { 'X-Api-Key': '', Cookie: '' },
        hint: null,
        source: 'runtime',
        sourceRef: null,
        updatedAt: '2026-12-04T00:00:00.000Z',
      },
    });
    const names = wrapper.findAll('input.mb-input-mono').filter((_, index) => index % 2 === 0);
    expect(names.map((input) => (input.element as HTMLInputElement).value)).toEqual([
      'X-Api-Key',
      'Cookie',
    ]);
    await wrapper.find('button[aria-label="Remove Header 2"]').trigger('click');
    await wrapper.find('form').trigger('submit');
    await flushPromises();
    expect(api.credentials.update).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'c1', data: { 'X-Api-Key': '' } }),
    );
  });
});
