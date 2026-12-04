import { pluginRpcKit, procedureGuards } from '@manablox/api-rpc/plugin';
import { describe, expect, it } from 'vitest';
import { webhooksPlugin } from '../src/server/plugin.js';
import { webhookRpc } from '../src/server/rpc.js';

describe('SEC-P0-6 webhooks procedure guards', () => {
  it('guards every procedure by a permission in the space', () => {
    const guards = procedureGuards(webhookRpc(pluginRpcKit(webhooksPlugin())));
    const unscoped = Object.entries(guards).filter(([, guard]) => !guard.startsWith('scoped:'));
    expect(unscoped).toEqual([]);
  });
});
