import { assertGrantsWithin, type Principal } from '@manablox/auth';
import { z } from 'zod';
import { authed, scoped } from '../base.js';
import { machineName, spaceItem, spaceScoped, uuid } from '../schemas.js';

const roleSchema = spaceScoped.extend({
  name: z.string().trim().min(1).max(100),
  machineName,
  description: z.string().max(500).nullable().optional(),
  /** `space:write`, `content:read` for every type, `content:read:<typeId>` for one. */
  permissions: z.array(z.string().max(120)).max(500),
});

/** Refuses a role write that hands out grants the caller lacks (SEC-P1-4). */
const handsOut =
  (principal: Principal | null, spaceId: string) =>
  (grants: readonly string[]): void =>
    assertGrantsWithin(principal, spaceId, grants);

/**
 * A space's roles. The rules are in `RoleService`; a caller hands out only grants it holds
 * (SEC-P1-4).
 */
export const roleRouter = {
  /** The grouped permission catalogue. */
  catalog: authed.handler(async ({ context }) => context.roles.catalog()),

  list: scoped('role:read')
    .input(spaceScoped)
    .handler(async ({ input, context }) => context.roles.list(input.spaceId)),

  get: scoped('role:read')
    .input(spaceItem)
    .handler(async ({ input, context }) => context.roles.get(input.spaceId, input.id)),

  create: scoped('role:write')
    .input(roleSchema)
    .handler(async ({ input, context }) => {
      const { spaceId, ...data } = input;
      return context.roles.create(spaceId, data, handsOut(context.principal, spaceId));
    }),

  update: scoped('role:write')
    .input(roleSchema.extend({ id: uuid }))
    .handler(async ({ input, context }) => {
      const { spaceId, id, ...data } = input;
      return context.roles.update(spaceId, id, data, handsOut(context.principal, spaceId));
    }),

  delete: scoped('role:write')
    .input(spaceItem)
    .handler(async ({ input, context }) => {
      await context.roles.delete(
        input.spaceId,
        input.id,
        handsOut(context.principal, input.spaceId),
      );
      return { ok: true };
    }),
};
