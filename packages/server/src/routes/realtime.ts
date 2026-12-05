import { allowedTypeIds, can, isSuperadmin, type Principal } from '@manablox/auth';
import {
  allPermissions,
  type CoreAuditTargetKind,
  ManabloxError,
  type NotificationEvent,
  type Permission,
  type RealtimeEvent,
} from '@manablox/core';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import type { Runtime } from '../bootstrap.js';
import { principal, principalOf, resolveRequestPrincipal } from '../middleware/principal.js';

/** Keeps proxies from closing an idle stream. */
const HEARTBEAT_MS = 25_000;

export interface RealtimeRouteOptions {
  /** Overridable for tests. */
  heartbeatMs?: number;
}

/**
 * What a space event needs, by target kind: the permission that reads the target. Kinds not
 * listed need `audit:read`; documents need `content:read` on their type.
 */
const SPACE_EVENT_PERMISSIONS: Partial<Record<CoreAuditTargetKind, Permission>> = {
  space: 'space:read',
  apiHost: 'space:read',
  environment: 'space:read',
  tag: 'space:read',
  contentType: 'contentType:read',
  // Edited grants change what members may do, so every member refreshes the session.
  role: 'space:read',
  asset: 'asset:read',
  menu: 'menu:read',
  redirect: 'redirect:read',
  credential: 'credential:read',
  member: 'user:read',
  invitation: 'user:read',
  audit: 'audit:read',
};

/** The permission a space event needs; a plugin's `<pluginId>.<entity>` its `<pluginId>:read`. */
function permissionToHear(targetKind: string): Permission {
  const core = SPACE_EVENT_PERMISSIONS[targetKind as CoreAuditTargetKind];
  if (core) return core;
  const dot = targetKind.indexOf('.');
  const read = dot > 0 ? (`${targetKind.slice(0, dot)}:read` as Permission) : null;
  return read && allPermissions().includes(read) ? read : 'audit:read';
}

/**
 * Space events reach those who may read their target there; instance events reach
 * superadmins and the affected user.
 */
export function canHear(principal: Principal, event: RealtimeEvent): boolean {
  const { spaceId, targetKind } = event;
  if (!spaceId) {
    if (isSuperadmin(principal)) return true;
    return (
      (targetKind === 'user' || targetKind === 'member') && event.targetId === principal.userId
    );
  }
  if (!can(principal, spaceId, 'space:read')) return false;
  if (targetKind === 'content') {
    // Without a type only a grant on every type will do.
    return event.typeId
      ? can(principal, spaceId, 'content:read', event.typeId)
      : allowedTypeIds(principal, spaceId, 'content:read') === null;
  }
  // Their own membership changes what they see.
  if (targetKind === 'member' && event.targetId === principal.userId) return true;
  return can(principal, spaceId, permissionToHear(targetKind));
}

/**
 * The event as `principal` receives it: who acted (an email address) only for those who may
 * see the space's members, superadmins and the actor.
 */
export function asHeardBy(principal: Principal, event: RealtimeEvent): RealtimeEvent {
  const { actor } = event;
  const person = actor.kind === 'user' || actor.kind === 'apikey';
  if (!person || actor.id === principal.userId || isSuperadmin(principal)) return event;
  if (event.spaceId && can(principal, event.spaceId, 'user:read')) return event;
  return { ...event, actor: { kind: actor.kind, id: null, label: '' } };
}

/** SSE feed of visible changes. No replay; the admin refetches on reconnect. */
export function realtimeRoutes(runtime: Runtime, options: RealtimeRouteOptions = {}): Hono {
  const app = new Hono();
  const heartbeatMs = options.heartbeatMs ?? HEARTBEAT_MS;

  app.get('/realtime/events', principal(runtime), async (c) => {
    // Re-resolved on every heartbeat so revoked access stops the stream.
    let caller = principalOf(c);
    if (!caller) throw ManabloxError.unauthorized();
    const userId = caller.userId;

    // Disable proxy buffering.
    c.header('x-accel-buffering', 'no');
    c.header('cache-control', 'no-cache, no-transform');

    return streamSSE(c, async (stream) => {
      let id = 0;
      let open = true;
      const queue: Promise<void>[] = [];

      const send = (event: RealtimeEvent): void => {
        if (!open || !caller || !canHear(caller, event)) return;
        queue.push(
          stream.writeSSE({
            event: 'change',
            id: String(++id),
            data: JSON.stringify(asHeardBy(caller, event)),
          }),
        );
      };
      const unsubscribe = runtime.realtime.subscribe(send);

      // Notifications go only to their recipient.
      const sendNotification = (event: NotificationEvent): void => {
        if (!open || event.userId !== caller?.userId) return;
        queue.push(
          stream.writeSSE({
            event: 'notification',
            id: String(++id),
            data: JSON.stringify(event),
          }),
        );
      };
      const unsubscribeNotifications = runtime.realtime.subscribeNotifications(sendNotification);

      let stop: () => void = () => {};
      const heartbeat = setInterval(() => {
        if (!open) return;
        queue.push(
          (async () => {
            let checked: typeof caller | undefined;
            try {
              checked = await resolveRequestPrincipal(runtime, c.req.raw.headers);
            } catch (error) {
              if (ManabloxError.is(error) && error.key === 'auth.apiKey.invalid') {
                // The key was revoked: the caller is gone.
                checked = null;
              } else {
                // A failed check keeps the session; the next heartbeat checks again.
                runtime.manablox.logger.warn(
                  { err: error, userId },
                  'realtime session check failed',
                );
              }
            }
            if (checked !== undefined) caller = checked;
            if (!caller) {
              // Tell the admin to sign out rather than reconnect.
              await stream.writeSSE({ event: 'expired', data: '' });
              stop();
              return;
            }
            await stream.writeSSE({ event: 'ping', data: '' });
          })(),
        );
      }, heartbeatMs);

      // Signals the stream is live; earlier changes are refetched.
      await stream.writeSSE({ event: 'ready', data: JSON.stringify({ userId }) });

      await new Promise<void>((finished) => {
        const done = () => {
          if (!open) return;
          open = false;
          clearInterval(heartbeat);
          unsubscribe();
          unsubscribeNotifications();
          finished();
        };
        stop = done;
        stream.onAbort(done);
        c.req.raw.signal.addEventListener('abort', done);
      });
      await Promise.allSettled(queue);
    });
  });

  return app;
}
