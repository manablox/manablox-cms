import { createTouchedIds, type ResponseMeta, type TouchedIds } from '@manablox/cache';
import type { ResolvedScope } from '@manablox/core';
import type { Manablox } from '@manablox/core/node';
import type { Repositories } from '@manablox/db';
import type { MediaService } from '@manablox/media';
import type {
  BlockDelivery,
  ContentService,
  DeliveryReader,
  Loaders,
  MenuService,
} from '@manablox/services';

export { createTouchedIds, type TouchedIds };

export interface GraphQLContext {
  manablox: Manablox;
  repos: Repositories;
  content: ContentService;
  media: MediaService;
  menus: MenuService;
  loaders: Loaders;
  /** Every content read goes through it: hooks, permissions, cache tags. */
  reader: DeliveryReader;
  /** Delivery reads the published projection unless the request is in preview mode. */
  preview: boolean;
  /**
   * Asset URLs carry a grant (`g=`): a management instance serves an asset that is not
   * published in production only to an editor, and a preview or staging page loads it
   * without the editor's session.
   */
  mediaGrants?: boolean;
  /** The space every read stays in; `null` lets a root field's `spaceId` name it, see `anySpace`. */
  spaceId: string | null;
  /**
   * Without `spaceId`, whether a root field's `spaceId` argument may name a space; the host
   * grants it to an instance superadmin only.
   */
  anySpace?: boolean;
  /** The request's environment of `spaceId`; production when absent. */
  scope?: ResolvedScope | null;
  /** Plugin block data delivered in `spaceId`; looked up on first use when absent. */
  blockData?: BlockDelivery[];
  /** Present only where a response cache is mounted. */
  touched?: TouchedIds;
  /** Filled by the response cache, read by the HTTP cache middleware. */
  delivery?: ResponseMeta;
}
