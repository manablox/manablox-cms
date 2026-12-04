import { pluginRpcKit, procedureGuards } from '@manablox/api-rpc/plugin';
import { describe, expect, it } from 'vitest';
import { websitePlugin } from '../../src/server/plugin.js';
import { websiteRpc } from '../../src/server/rpc/index.js';

describe('SEC-P0-6 website procedure guards', () => {
  it('guards every procedure by a permission in the space', () => {
    const guards = procedureGuards(websiteRpc(pluginRpcKit(websitePlugin())));
    const unscoped = Object.entries(guards).filter(([, guard]) => !guard.startsWith('scoped:'));
    expect(unscoped).toEqual([]);
  });
});
