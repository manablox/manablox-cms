import { ManabloxError } from '@manablox/core';
import { signBody } from '@manablox/core/node';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { WorkflowActionNode, WorkflowNode } from '../src/sdk.js';
import { workflowsData } from '../src/server/data.js';
import { type WorkflowRow, workflowRepos } from '../src/server/db/index.js';
import { action, called, chain } from './helpers/graph.js';
import { createWorkflowHarness, type WorkflowHarness } from './helpers/harness.js';

let h: WorkflowHarness;
const calls: Array<{ url: string; headers: Headers; body: string }> = [];

beforeAll(async () => {
  h = await createWorkflowHarness('http_secrets', {
    listen: false,
    config: { net: { allowPrivateNetwork: true } },
    engine: {
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        const request = new Request(input, init);
        calls.push({ url: request.url, headers: request.headers, body: await request.text() });
        return new Response('{"ok":true}', { headers: { 'content-type': 'application/json' } });
      }) as typeof fetch,
    },
  });
});

afterAll(async () => {
  await h?.close();
});

beforeEach(() => {
  calls.length = 0;
});

const http = (config: Record<string, unknown> = {}, extra: Partial<WorkflowNode> = {}) =>
  action(
    'call',
    'http',
    {
      method: 'POST',
      url: 'https://hooks.test/x',
      headers: [],
      body: { mode: 'event', template: '' },
      timeoutMs: 5000,
      allowErrorStatus: false,
      ...config,
    },
    extra,
  );

/** The problems a save reports, as `key@path`. */
async function refused(node: WorkflowNode): Promise<string[]> {
  try {
    await h.workflow(`Refused ${node.id}`, called(), chain(node));
  } catch (error) {
    if (!ManabloxError.is(error)) throw error;
    return (error.details ?? []).map((detail) => `${detail.key}@${(detail.path ?? []).join('.')}`);
  }
  return [];
}

const store = () => workflowRepos(h.repos);

/** Writes `nodes` into the workflow's draft and every version, as before SEC-M20. */
async function storeAsBefore(workflow: WorkflowRow, nodes: WorkflowNode[]): Promise<WorkflowRow> {
  for (const graph of await store().workflows.listHttpGraphs()) {
    const owned =
      graph.place === 'draft'
        ? graph.id === workflow.id
        : (await store().workflows.listVersionsOf([workflow.id])).some((v) => v.id === graph.id);
    if (owned) await store().workflows.setGraphNodes(graph, nodes);
  }
  return (await store().workflows.findById(workflow.id)) as WorkflowRow;
}

const pending = () =>
  workflowsData.sealed?.pending({ manablox: h.manablox, repos: h.repos }) ?? Promise.resolve(-1);
const rotate = () =>
  h.repos.transaction(
    (repos) =>
      workflowsData.sealed?.rotate({ manablox: h.manablox, repos }, (value) => value) ??
      Promise.resolve(-1),
  );

const nodeOf = (row: { nodes: WorkflowNode[] }) => row.nodes[0] as WorkflowActionNode;

describe('SEC-M20 an HTTP node keeps no secret in its settings', () => {
  it('refuses a written-out header that carries a secret', async () => {
    expect(
      await refused(
        http({
          headers: [
            { name: 'Authorization', value: 'Bearer abc' },
            { name: 'X-Api-Key', value: 'k-1' },
            { name: 'Cookie', value: 'sid=1' },
          ],
        }),
      ),
    ).toEqual([
      'plugins.workflows.node.http.headerSecret@nodes.0.config.headers.0.value',
      'plugins.workflows.node.http.headerSecret@nodes.0.config.headers.1.value',
      'plugins.workflows.node.http.headerSecret@nodes.0.config.headers.2.value',
    ]);

    // Taken from the run, or not a secret by its name: allowed.
    const saved = await h.workflow(
      'Allowed headers',
      called(),
      chain(
        http({
          headers: [
            { name: 'Authorization', value: 'Bearer {{ event }}' },
            { name: 'X-Trace', value: 'abc' },
          ],
          // From before: dropped on save.
          secret: 's3cret',
        }),
      ),
    );
    expect(nodeOf(saved).config).not.toHaveProperty('secret');
  });

  it('takes the signing secret from a signing credential in its own slot', async () => {
    const bearer = await h.credentials.create(h.spaceId, {
      name: 'A token',
      kind: 'bearer',
      data: { token: 't' },
    });
    expect(await refused(http({}, { signingCredentialId: bearer.id }))).toEqual([
      'plugins.workflows.action.credentialKind@nodes.0.signingCredentialId',
    ]);
    const signing = await h.credentials.create(h.spaceId, {
      name: 'A signing secret',
      kind: 'signing',
      data: { secret: 'sign-me' },
    });
    expect(
      await refused(
        action('shape', 'transform.json', { template: '{}' }, { signingCredentialId: signing.id }),
      ),
    ).toEqual(['plugins.workflows.action.signingUnsupported@nodes.0.signingCredentialId']);

    const workflow = await h.workflow(
      'Signed',
      called(),
      chain(http({}, { signingCredentialId: signing.id })),
    );
    const run = await h.engine.testRun(workflow);
    expect(run.status, JSON.stringify(run.log)).toBe('succeeded');
    expect(calls[0]?.headers.get('x-manablox-signature')).toBe(
      signBody('sign-me', calls[0]?.body ?? ''),
    );

    // An empty slot, as an import leaves it, fails rather than sending unsigned.
    const slot = await h.credentials.createSlot(
      h.spaceId,
      {
        id: crypto.randomUUID(),
        name: 'Imported signing',
        slug: 'imported-signing',
        kind: 'signing',
        provider: '',
      },
      'test',
    );
    const unfilled = await h.workflow(
      'Unfilled',
      called(),
      chain(http({}, { signingCredentialId: slot.id })),
    );
    const failed = await h.engine.testRun(unfilled);
    expect(failed.status).toBe('failed');
    expect(failed.log.find((entry) => entry.key === 'call')?.messageKey).toBe(
      'plugins.workflows.run.signingEmpty',
    );
    expect(calls).toHaveLength(1);
  });

  it('refuses to run a node with a secret in its settings instead of sending unsigned', async () => {
    const workflow = await h.workflow('Before credentials', called(), chain(http()));
    const node = nodeOf(workflow);
    for (const config of [
      { ...node.config, secret: 's3cret' },
      { ...node.config, headers: [{ name: 'X-Api-Key', value: 'k-123' }] },
    ]) {
      const row = await storeAsBefore(workflow, [{ ...node, config }]);
      const run = await h.engine.testRun(row);
      expect(run.status).toBe('failed');
      expect(run.log.find((entry) => entry.key === 'call')?.messageKey).toBe(
        'plugins.workflows.run.plaintextSecret',
      );
    }
    expect(calls).toHaveLength(0);
    await store().workflows.delete(workflow.id);
  });

  it('moves the secrets into credentials when the secrets are rotated', async () => {
    expect(await pending()).toBe(0);
    const moving = await h.workflow('Moving', called(), chain(http()));
    const node = nodeOf(moving);
    const before = await storeAsBefore(moving, [
      {
        ...node,
        config: {
          ...node.config,
          secret: 's3cret',
          headers: [
            { name: 'X-Api-Key', value: 'k-123' },
            { name: 'X-Trace', value: 'abc' },
          ],
        },
      },
    ]);
    // A test run freezes the draft, secrets and all.
    await h.engine.testRun(before);

    // Its credential slot is taken: the headers cannot move.
    const bearer = await h.credentials.create(h.spaceId, {
      name: 'Stuck token',
      kind: 'bearer',
      data: { token: 't' },
    });
    const stuck = await h.workflow('Stuck', called(), chain(http({}, { credentialId: bearer.id })));
    const stuckNode = nodeOf(stuck);
    await storeAsBefore(stuck, [
      {
        ...stuckNode,
        config: { ...stuckNode.config, headers: [{ name: 'Authorization', value: 'Basic x' }] },
      },
    ]);

    // Draft, version and test run of the first; draft and version of the second.
    expect(await pending()).toBe(5);
    expect(await rotate()).toBe(3);
    expect(await pending()).toBe(2);
    expect(await rotate()).toBe(0);

    const after = (await store().workflows.findById(moving.id)) as WorkflowRow;
    const moved = nodeOf(after);
    expect(moved.config).not.toHaveProperty('secret');
    expect(moved.config.headers).toEqual([{ name: 'X-Trace', value: 'abc' }]);
    const signing = await h.credentials.resolve(h.spaceId, moved.signingCredentialId as string);
    expect(signing).toMatchObject({ kind: 'signing', data: { secret: 's3cret' } });
    const headers = await h.credentials.resolve(h.spaceId, moved.credentialId as string);
    expect(headers).toMatchObject({ kind: 'headers', data: { 'X-Api-Key': 'k-123' } });

    // The version and the test run point at the same two credentials.
    const [version] = await store().workflows.listVersionsOf([moving.id]);
    expect(nodeOf(version as { nodes: WorkflowNode[] })).toMatchObject({
      credentialId: moved.credentialId,
      signingCredentialId: moved.signingCredentialId,
    });
    const frozen = await store().runs.listHttpDefinitions();
    expect(frozen.map((run) => run.definition.nodes[0] as WorkflowActionNode)).toContainEqual(
      expect.objectContaining({
        credentialId: moved.credentialId,
        signingCredentialId: moved.signingCredentialId,
      }),
    );

    // It runs again, sending the header and signing as before.
    const run = await h.engine.testRun(after);
    expect(run.status, JSON.stringify(run.log)).toBe('succeeded');
    const sent = calls.at(-1);
    expect(sent?.headers.get('x-api-key')).toBe('k-123');
    expect(sent?.headers.get('x-trace')).toBe('abc');
    expect(sent?.headers.get('x-manablox-signature')).toBe(signBody('s3cret', sent?.body ?? ''));

    // The stuck one is left for a person.
    expect(
      nodeOf((await store().workflows.findById(stuck.id)) as WorkflowRow).config,
    ).toMatchObject({ headers: [{ name: 'Authorization', value: 'Basic x' }] });
  });
});
