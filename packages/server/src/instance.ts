import type { ManabloxConfig } from '@manablox/core';
import { Manablox } from '@manablox/core/node';
import { createDatabase, createRepositories, databaseRoleWarning } from '@manablox/db';
import { loadInstance, RealtimeService } from '@manablox/services';
import { countQuery } from './middleware/query-count.js';
import { checkPluginResources } from './plugin-runtime.js';

/** The instance, its database and repositories, and the content type registry loaded. */
export async function openInstance(config: ManabloxConfig) {
  const manablox = new Manablox(config);
  const handle = await createDatabase(manablox.config.database, { onQuery: countQuery });
  if (manablox.config.server.mode === 'management') {
    const warning = await databaseRoleWarning(handle, process.env.NODE_ENV === 'production');
    if (warning) manablox.logger.warn(warning);
  }
  const realtime = new RealtimeService(manablox);

  // The registry needs runtime content types before anything reads it.
  const repos = createRepositories(handle, manablox.contentTypes, {
    audit: {
      // The action already happened, so log rather than throw.
      onError: (error, input) =>
        manablox.logger.error({ err: error, action: input.action }, 'audit entry not written'),
      // Audit entries drive admin realtime updates.
      onAppended: (row) => realtime.publishAudit(row),
    },
  });
  await loadInstance(manablox, repos);
  await manablox.init(await repos.contentTypes.listAll());
  // A broken code resource of a plugin kind stops the start, like a broken content type.
  checkPluginResources(manablox);
  return { manablox, handle, repos, realtime };
}
