/** What the engine hands actions: repositories, content and approvals, mail, push and the limits. */

import type { Repositories } from '@manablox/db';
import type { ApprovalService, ContentService, Mailer, Pusher } from '@manablox/services';

/** The content writes the content actions make, straight on `ContentService`. */
export type WorkflowContentWrites = Pick<
  ContentService,
  'create' | 'update' | 'publish' | 'unpublish'
>;

/** How long runs may take and how much a crawl may read; the plugin's options. */
export interface WorkflowLimits {
  /** Seconds one run may take, delays excluded. */
  runTimeoutSeconds: number;
  /** Pages one crawl may fetch, whatever the node asks for. */
  maxCrawlPages: number;
}

/** Asks for review of a document instead of publishing it. */
export type WorkflowApprovals = Pick<ApprovalService, 'request'>;

/** What the engine hands every action; some are missing outside management instances. */
export interface WorkflowActionServices {
  repos: Repositories;
  mailer: Mailer | null;
  pusher: Pusher | null;
  content: WorkflowContentWrites | null;
  approvals: WorkflowApprovals | null;
  limits: WorkflowLimits;
}
