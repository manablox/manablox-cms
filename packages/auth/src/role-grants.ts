import { isBuiltInRole, permissionsFor } from '@manablox/core';
import type { Repositories } from '@manablox/db';
import type { RoleGrants } from './rbac.js';

/** The grants `role` carries in the space; `null` when the space has no such role. */
export async function roleGrants(
  repos: Pick<Repositories, 'roles'>,
  spaceId: string,
  role: string,
): Promise<RoleGrants | null> {
  if (isBuiltInRole(role)) return { role, grants: permissionsFor(role) };
  const row = await repos.roles.findByMachineName(spaceId, role);
  return row ? { role, grants: row.permissions } : null;
}
