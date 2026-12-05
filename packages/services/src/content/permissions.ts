import {
  type ContentTypeDefinition,
  type ContentTypeRegistry,
  type FieldDefinition,
  ManabloxError,
} from '@manablox/core';
import type { ContentFilter, ContentRow } from '@manablox/db';
import type { Actor } from './types.js';

export function hasRole(actor: Actor | null, roles: string[] | undefined): boolean {
  if (!roles || roles.length === 0) return true;
  if (!actor) return false;
  return roles.some((role) => actor.roles.includes(role));
}

const readRestrictedByFields = new WeakMap<readonly FieldDefinition[], FieldDefinition[]>();

/** The type's role-gated fields, computed once per fields list. */
export function readRestrictedFields(contentType: ContentTypeDefinition): FieldDefinition[] {
  let restricted = readRestrictedByFields.get(contentType.fields);
  if (!restricted) {
    restricted = contentType.fields.filter((field) => field.readRoles?.length);
    readRestrictedByFields.set(contentType.fields, restricted);
  }
  return restricted;
}

/** Strips the fields an actor may not read. The row is not mutated. */
export function applyReadPermissions(
  row: ContentRow,
  contentType: ContentTypeDefinition,
  actor: Actor | null,
): ContentRow {
  const restricted = readRestrictedFields(contentType);
  if (restricted.length === 0) return row;

  const fields = { ...row.fields };
  for (const field of restricted) {
    if (!hasRole(actor, field.readRoles)) delete fields[field.name];
  }
  return { ...row, fields };
}

/**
 * Refuses a field filter on a field the actor may not read in any type the filter covers:
 * which documents match would reveal its value.
 */
export function assertReadableFilters(
  registry: ContentTypeRegistry,
  filter: ContentFilter,
  actor: Actor | null,
): void {
  if (!filter.fields?.length) return;
  const types = filter.typeIds?.length
    ? filter.typeIds.flatMap((id) => registry.tryGet(id) ?? [])
    : registry.contentTypes.filter(
        (type) => !filter.spaceId || type.spaceId === null || type.spaceId === filter.spaceId,
      );
  for (const { name } of filter.fields) {
    for (const type of types) {
      const field = type.fields.find((entry) => entry.name === name);
      if (field && !hasRole(actor, field.readRoles)) {
        throw ManabloxError.forbidden('query.field.notReadable', { field: name });
      }
    }
  }
}

/** Fields the actor may not write keep their stored values. */
export function mergeWritableFields(
  stored: Record<string, unknown>,
  incoming: Record<string, unknown>,
  contentType: ContentTypeDefinition,
  actor: Actor | null,
): Record<string, unknown> {
  const restricted = contentType.fields.filter((field) => field.writeRoles?.length);
  if (restricted.length === 0) return incoming;

  const out = { ...incoming };
  for (const field of restricted) {
    if (!hasRole(actor, field.writeRoles)) out[field.name] = stored[field.name];
  }
  return out;
}
