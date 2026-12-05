import type { CredentialKind } from '@manablox/core';
import type { Manablox } from '@manablox/core/node';
import type { Repositories } from '@manablox/db';
import { CredentialService } from '@manablox/services';
import type { WorkflowActionNode, WorkflowNode } from '../sdk/workflow.js';
import { httpPlaintext } from './actions/http.js';
import { keyValueRows } from './actions/shared.js';
import { workflowRepos } from './db/index.js';

/**
 * SEC-M20: HTTP nodes once kept their signing secret and secret headers in their settings, so
 * in every stored graph. `manablox secrets rotate` moves them into credentials; until then the
 * start counts them as pending and the node refuses to run.
 */

/** An HTTP node holding a secret in its settings. */
function holdsPlaintext(node: WorkflowNode): node is WorkflowActionNode {
  if (node.kind !== 'action' || node.action !== 'http') return false;
  const found = httpPlaintext(node.config);
  return found.secret !== null || found.headers.length > 0;
}

/** How many nodes, over drafts, versions and test runs, hold a secret in their settings. */
export async function pendingPlaintext(repos: Repositories): Promise<number> {
  const store = workflowRepos(repos);
  let pending = 0;
  for (const graph of await store.workflows.listHttpGraphs()) {
    pending += graph.nodes.filter(holdsPlaintext).length;
  }
  for (const run of await store.runs.listHttpDefinitions()) {
    pending += run.definition.nodes.filter(holdsPlaintext).length;
  }
  return pending;
}

/**
 * Moves the secrets into credentials of the node's space: the signing secret into a `signing`
 * credential in the node's signing slot, secret headers into a `headers` credential in its
 * request headers slot, next to whatever credential it already uses. The same node's values in
 * its draft, versions and test runs share one credential. Returns how many nodes it changed.
 */
export async function movePlaintext(manablox: Manablox, repos: Repositories): Promise<number> {
  const store = workflowRepos(repos);
  const credentials = new CredentialService(manablox, repos);
  const made = new Map<string, string>();

  async function credentialFor(
    spaceId: string,
    node: WorkflowActionNode,
    kind: CredentialKind,
    name: string,
    data: Record<string, string>,
  ): Promise<string> {
    const key = JSON.stringify([spaceId, node.id, kind, Object.entries(data).sort()]);
    const known = made.get(key);
    if (known) return known;
    const { id } = await credentials.create(spaceId, { name, kind, data });
    made.set(key, id);
    return id;
  }

  /** The node with what could move moved; the same object when nothing could. */
  async function secure(
    spaceId: string,
    workflow: string,
    node: WorkflowActionNode,
  ): Promise<WorkflowActionNode> {
    const label = `${workflow}: ${node.name || node.key}`;
    const found = httpPlaintext(node.config);
    let next = node;

    if (found.secret) {
      const { secret: _secret, ...config } = next.config;
      next = {
        ...next,
        config,
        signingCredentialId:
          next.signingCredentialId ??
          (await credentialFor(spaceId, node, 'signing', `${label} signing`, {
            secret: found.secret,
          })),
      };
    }

    if (found.headers.length > 0) {
      // Saving refuses secret headers, so only a row edited by hand gets here; its headers
      // stay rather than being dropped.
      if (next.headersCredentialId) {
        manablox.logger.warn(
          { workflow, node: node.key, headers: found.headers.map((header) => header.name) },
          'an HTTP node keeps secret headers in its settings next to a request headers credential: add them to that credential by hand',
        );
        return next;
      }
      next = {
        ...next,
        config: {
          ...next.config,
          headers: keyValueRows(next.config.headers).filter(
            (row) =>
              !found.headers.some(
                (header) => header.name === row.name && header.value === row.value,
              ),
          ),
        },
        headersCredentialId: await credentialFor(
          spaceId,
          node,
          'headers',
          `${label} headers`,
          Object.fromEntries(found.headers.map((header) => [header.name.trim(), header.value])),
        ),
      };
    }
    return next;
  }

  /** The nodes with their secrets moved; null when none moved. */
  async function rewrite(
    spaceId: string,
    workflow: string,
    nodes: WorkflowNode[],
  ): Promise<{ nodes: WorkflowNode[]; moved: number } | null> {
    let moved = 0;
    const out: WorkflowNode[] = [];
    for (const node of nodes) {
      const next = holdsPlaintext(node) ? await secure(spaceId, workflow, node) : node;
      if (next !== node) moved++;
      out.push(next);
    }
    return moved > 0 ? { nodes: out, moved } : null;
  }

  let moved = 0;
  for (const graph of await store.workflows.listHttpGraphs()) {
    const result = await rewrite(graph.spaceId, graph.name, graph.nodes);
    if (!result) continue;
    await store.workflows.setGraphNodes(graph, result.nodes);
    moved += result.moved;
  }
  for (const run of await store.runs.listHttpDefinitions()) {
    const result = await rewrite(run.spaceId, run.definition.name, run.definition.nodes);
    if (!result) continue;
    await store.runs.setDefinition(run.id, { ...run.definition, nodes: result.nodes });
    moved += result.moved;
  }
  return moved;
}
