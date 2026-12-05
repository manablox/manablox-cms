import {
  type AuditActor,
  allPermissions,
  type ContentPermission,
  grantsBeyond,
  grantsCover,
  intersectGrants,
  ManabloxError,
  type Permission,
  permissionsFor,
  RESOLVED_IP_HEADER,
  type SpaceRole,
  typesCoveredBy,
} from '@manablox/core';

export {
  ALL_PERMISSIONS,
  allPermissions,
  BUILT_IN_ROLES,
  type BuiltInRole,
  CONTENT_ACTIONS,
  type ContentAction,
  type ContentPermission,
  type Grant,
  grantsBeyond,
  grantsCover,
  intersectGrants,
  isBuiltInRole,
  normaliseGrants,
  PERMISSION_GROUPS,
  type Permission,
  type PermissionGroup,
  parseGrant,
  permissionGroups,
  permissionsFor,
  type SpaceRole,
  typesCoveredBy,
} from '@manablox/core';

export interface Principal {
  userId: string;
  email: string;
  /** Instance-wide role; `superadmin` short-circuits every space check. */
  role: string;
  /** Space id -> role name. */
  spaces: Record<string, SpaceRole>;
  /** Space id -> resolved grants; absent for built-in roles. */
  permissions?: Record<string, readonly string[]>;
  /** True when authenticated with an API key. */
  viaApiKey?: boolean;
  /** For the audit log. */
  apiKeyId?: string | null;
  apiKeyName?: string | null;
  /** API key space restriction; `null` for none. Binds a superadmin too. */
  allowedSpaceIds?: string[] | null;
  /** API key environment restriction by environment id; `null` for none. */
  allowedEnvironmentIds?: string[] | null;
  /** API key grant restriction; `null` for none. Binds a superadmin too. */
  allowedGrants?: readonly string[] | null;
  /** Signed in, but the two-factor policy asks for enrolment first; holds no grants. */
  twoFactorPending?: boolean;
  /** When the session began; absent for API keys. */
  signedInAt?: Date;
}

/** The principal as the audit log records it; anonymous requests act as the system. */
export function auditActorFor(
  principal: Principal | null,
  request?: { headers: Headers; requestId?: string | null | undefined },
): AuditActor {
  const detail: Record<string, unknown> = {};
  if (request) {
    const ip = request.headers.get(RESOLVED_IP_HEADER);
    if (ip) detail.ip = ip;
    const userAgent = request.headers.get('user-agent');
    if (userAgent) detail.userAgent = userAgent.slice(0, 300);
    if (request.requestId) detail.requestId = request.requestId;
  }
  if (!principal) return { kind: 'system', id: null, label: 'anonymous', detail };
  if (principal.viaApiKey) {
    detail.apiKeyId = principal.apiKeyId ?? null;
    detail.apiKeyName = principal.apiKeyName ?? null;
    return { kind: 'apikey', id: principal.userId, label: principal.email, detail };
  }
  return { kind: 'user', id: principal.userId, label: principal.email, detail };
}

/** The grants a principal's role gives in a space. */
export function grantsIn(principal: Principal, spaceId: string): readonly string[] {
  const role = principal.spaces[spaceId];
  if (!role) return [];
  return principal.permissions?.[spaceId] ?? permissionsFor(role);
}

/** The role's grants in a space, narrowed by any API key restriction. */
export function effectiveGrants(principal: Principal, spaceId: string): readonly string[] {
  if (principal.allowedSpaceIds && !principal.allowedSpaceIds.includes(spaceId)) return [];
  const held = principal.role === 'superadmin' ? allPermissions() : grantsIn(principal, spaceId);
  return principal.allowedGrants ? intersectGrants(held, principal.allowedGrants) : held;
}

export function can(
  principal: Principal | null,
  spaceId: string | null,
  permission: Permission,
  typeId?: string | null,
): boolean {
  if (!principal) return false;
  // Before the superadmin short-circuit: restrictions bind superadmins too.
  if (principal.allowedSpaceIds && (!spaceId || !principal.allowedSpaceIds.includes(spaceId))) {
    return false;
  }
  if (principal.allowedGrants && !grantsCover(principal.allowedGrants, permission, typeId)) {
    return false;
  }
  if (principal.role === 'superadmin') return true;
  if (!spaceId) return false;
  return grantsCover(grantsIn(principal, spaceId), permission, typeId);
}

export function assertCan(
  principal: Principal | null,
  spaceId: string | null,
  permission: Permission,
  typeId?: string | null,
): void {
  if (can(principal, spaceId, permission, typeId)) return;
  if (!principal) throw ManabloxError.unauthorized();
  throw ManabloxError.forbidden('auth.forbidden', {
    permission,
    spaceId,
    ...(typeId ? { typeId } : {}),
  });
}

/**
 * An instance-wide superadmin: the role, and no API key restriction to spaces, environments
 * or grants, as a restricted key must not reach what only the unrestricted role may do.
 */
export function isSuperadmin(principal: Principal | null): boolean {
  return (
    principal?.role === 'superadmin' &&
    !principal.allowedSpaceIds &&
    !principal.allowedEnvironmentIds &&
    !principal.allowedGrants
  );
}

/** Requires an instance-wide superadmin; see `isSuperadmin`. */
export function assertSuperadmin(principal: Principal | null): asserts principal is Principal {
  if (!principal) throw ManabloxError.unauthorized();
  if (!isSuperadmin(principal)) throw ManabloxError.forbidden('auth.superadminRequired');
}

/** A role as it is handed out: its name and the grants it carries in the space. */
export interface RoleGrants {
  role: string;
  grants: readonly string[];
}

/** Refuses `grants` the principal does not hold in the space; an unrestricted superadmin holds all. */
export function assertGrantsWithin(
  principal: Principal | null,
  spaceId: string,
  grants: readonly string[],
): void {
  if (!principal) throw ManabloxError.unauthorized();
  if (isSuperadmin(principal)) return;
  const beyond = grantsBeyond(effectiveGrants(principal, spaceId), grants);
  if (beyond.length) {
    throw ManabloxError.forbidden('auth.grant.beyondOwn', { spaceId, grants: beyond.join(', ') });
  }
}

/**
 * Whether the principal may give a member `next` (`null`: remove them) in place of `current`.
 * An unrestricted superadmin may. Only an owner gives, changes or takes `owner`. Otherwise both
 * roles may carry only grants the principal holds there: no one hands out more than they have,
 * nor demotes or removes someone above them.
 */
export function assertMayGrant(
  principal: Principal | null,
  spaceId: string,
  next: RoleGrants | null,
  current: RoleGrants | null = null,
): void {
  if (!principal) throw ManabloxError.unauthorized();
  if (isSuperadmin(principal)) return;
  const owner = principal.role === 'superadmin' || principal.spaces[spaceId] === 'owner';
  if ((next?.role === 'owner' || current?.role === 'owner') && !owner) {
    throw ManabloxError.forbidden('auth.grant.ownerOnly', { spaceId });
  }
  assertGrantsWithin(principal, spaceId, [...(next?.grants ?? []), ...(current?.grants ?? [])]);
}

/** Content types a principal may act on in a space, or `null` for all. */
export function allowedTypeIds(
  principal: Principal | null,
  spaceId: string,
  permission: ContentPermission,
): string[] | null {
  if (!principal) return [];
  if (principal.role === 'superadmin' && !principal.allowedGrants) return null;
  return typesCoveredBy(effectiveGrants(principal, spaceId), permission);
}

/** Roles used by field-level `readRoles`/`writeRoles` checks. */
export function actorRoles(principal: Principal | null, spaceId: string | null): string[] {
  if (!principal) return [];
  const roles = [principal.role];
  if (spaceId && principal.spaces[spaceId]) roles.push(principal.spaces[spaceId]);
  return roles;
}
