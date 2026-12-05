import { allowedTypeIdsIn, assertOnType, type RpcContext } from '@manablox/api-rpc/plugin';
import { can } from '@manablox/auth';
import { ManabloxError } from '@manablox/core';

/** Nodes that publish what they write when their `publish` switch is on. */
const PUBLISHING_ACTIONS = new Set(['content.create', 'content.update']);

interface NodeLike {
  kind?: unknown;
  action?: unknown;
  enabled?: unknown;
  key?: unknown;
  name?: unknown;
  config?: unknown;
}

/**
 * SEC-M18: only someone who may publish the documents saves a workflow that publishes them,
 * so `workflows:write` alone publishes nothing. A node naming its type needs `content:publish`
 * on that type; one taking the type from the run needs it on every type. Runs are not checked
 * against whoever saved the workflow, and a type under review is asked for, not published.
 */
export function assertMayPublish(
  context: RpcContext,
  spaceId: string,
  nodes: readonly unknown[],
): void {
  for (const node of nodes as readonly NodeLike[]) {
    if (node.kind !== 'action' || node.enabled === false) continue;
    if (typeof node.action !== 'string' || !PUBLISHING_ACTIONS.has(node.action)) continue;
    const config = (node.config ?? {}) as { publish?: unknown; typeId?: unknown };
    if (!config.publish) continue;
    const typeId = typeof config.typeId === 'string' ? config.typeId.trim() : '';
    // Named as the editor shows it: its name, else its key.
    const name =
      (typeof node.name === 'string' && node.name) ||
      (typeof node.key === 'string' ? node.key : '');
    if (typeId) {
      try {
        assertOnType(context, spaceId, 'content:publish', typeId);
      } catch {
        throw ManabloxError.forbidden('plugins.workflows.node.content.publishForbidden', {
          node: name,
          typeId,
        });
      }
      continue;
    }
    const everyType =
      can(context.principal, spaceId, 'content:publish') &&
      allowedTypeIdsIn(context, spaceId, 'content:publish') === null;
    if (!everyType) {
      throw ManabloxError.forbidden('plugins.workflows.node.content.publishAnyType', {
        node: name,
      });
    }
  }
}
