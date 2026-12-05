import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { contentCreateAction, contentUpdateAction } from '../src/server/actions/content.js';
import { WorkflowEngine } from '../src/server/engine/index.js';
import { action, called, chain } from './helpers/graph.js';
import { createWorkflowHarness, START, type WorkflowHarness } from './helpers/harness.js';

let h: WorkflowHarness;
let engine: WorkflowEngine;
let reviewedType: string;

beforeAll(async () => {
  h = await createWorkflowHarness('content_publish', {
    contentTypes: [{ name: 'page', fields: [] }],
    listen: false,
  });
  reviewedType = (
    await h.ctx.contentTypes.create({
      name: 'reviewed',
      spaceId: h.spaceId,
      requiresApproval: true,
      fields: [],
    })
  ).id;
  // As on a management instance: content writes and review requests.
  engine = new WorkflowEngine(h.manablox, h.repos, {
    content: h.content,
    approvals: h.ctx.approvals,
    now: () => START,
  });
});

afterAll(async () => {
  await h?.close();
});

/** Runs a workflow of one node writing and publishing a document; the node's log line. */
async function runOne(node: ReturnType<typeof action>) {
  const workflow = await h.workflow(`Writes ${node.id}`, called(), chain(node));
  const run = await engine.testRun(workflow);
  expect(run.status, JSON.stringify(run.log)).toBe('succeeded');
  return run.log.find((entry) => entry.key === 'write');
}

const create = (typeId: string, title: string) =>
  action('write', 'content.create', {
    ...contentCreateAction.defaults(),
    typeId,
    locale: 'en',
    title,
    publish: true,
  });

describe('SEC-M18 a content node that publishes', () => {
  it('asks for approval of a type under review instead of publishing it', async () => {
    const line = await runOne(create(reviewedType, 'Needs a look'));
    const id = (line?.detail as { id: string }).id;
    expect(line?.detail).toMatchObject({ status: 'draft', approval: 'requested' });
    expect((await h.repos.content.findById(id))?.status).toBe('draft');
    expect(await h.repos.approvals.findPendingByContent(id)).toMatchObject({ status: 'pending' });

    // Writing it again leaves the open request as it is.
    const again = await runOne(
      action('write', 'content.update', {
        ...contentUpdateAction.defaults(),
        contentId: id,
        typeId: reviewedType,
        locale: 'en',
        title: 'Needs a look, changed',
        publish: true,
      }),
    );
    expect(again?.detail).toMatchObject({ status: 'draft', approval: 'requested' });
    expect(
      (await h.repos.approvals.listByContent(id)).filter((entry) => entry.status === 'pending'),
    ).toHaveLength(1);
  });

  it('publishes a type without review', async () => {
    const line = await runOne(create(h.pageType, 'Straight out'));
    expect(line?.detail).toMatchObject({ status: 'published' });
    expect(line?.detail).not.toHaveProperty('approval');
  });
});
