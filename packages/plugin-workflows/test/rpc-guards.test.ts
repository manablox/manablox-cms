import { pluginRpcKit, procedureGuards } from '@manablox/api-rpc/plugin';
import type { Principal } from '@manablox/auth';
import { DefaultControls } from '@manablox/core';
import { ids } from '@manablox/core/testing';
import { call } from '@orpc/server';
import { describe, expect, it, vi } from 'vitest';
import { workflowsPlugin } from '../src/server/plugin.js';
import { workflowRpc } from '../src/server/rpc.js';

const rpc = workflowRpc(pluginRpcKit(workflowsPlugin()));

const editorOf = (spaceId: string): Principal => ({
  userId: ids.user,
  email: 'editor@example.com',
  role: 'editor',
  spaces: { [spaceId]: 'owner' },
});

/** A context whose workflows service records what the catalog was asked for. */
function context(principal: Principal) {
  const catalog = vi.fn(async () => ({ credentials: [{ id: 'secret-credential' }] }));
  const ctx = {
    manablox: {
      controls: new DefaultControls(),
      plugin: () => ({ services: { workflows: { catalog } } }),
      plugins: {},
    },
    environments: {
      forRequest: vi.fn(async (spaceId: string) => ({
        spaceId,
        environmentId: '00000000-0000-4000-8000-00000000e0e0',
        machineName: 'production',
        production: true,
      })),
    },
    spaces: { assertWritable: vi.fn() },
    principal,
    headers: new Headers(),
  };
  return { ctx, catalog };
}

describe('SEC-P0-6 workflows procedure guards', () => {
  it('guards every procedure by a permission in the space', () => {
    const unscoped = Object.entries(procedureGuards(rpc)).filter(
      ([, guard]) => !guard.startsWith('scoped:'),
    );
    expect(unscoped).toEqual([]);
  });

  it('refuses the catalog of a space the caller cannot read, with its credentials', async () => {
    const { ctx, catalog } = context(editorOf(ids.space));
    await expect(
      call(rpc.catalog, { spaceId: ids.otherSpace } as never, { context: ctx as never }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(catalog).not.toHaveBeenCalled();
  });
});
