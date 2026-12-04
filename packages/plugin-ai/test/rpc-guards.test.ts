import { pluginRpcKit, procedureGuards } from '@manablox/api-rpc/plugin';
import { describe, expect, it } from 'vitest';
import { aiPlugin } from '../src/server/plugin.js';
import { aiRpc } from '../src/server/rpc.js';

describe('SEC-P0-6 ai procedure guards', () => {
  it('guards every procedure by a permission in the space', () => {
    const guards = procedureGuards(aiRpc(pluginRpcKit(aiPlugin())));
    const unscoped = Object.entries(guards).filter(([, guard]) => !guard.startsWith('scoped:'));
    expect(unscoped).toEqual([]);
  });
});
