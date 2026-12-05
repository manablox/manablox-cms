import { createHash } from 'node:crypto';
import {
  type ContentTypeDefinition,
  type ContentTypeRegistry,
  fieldBlocks,
  fieldItems,
  fieldSearchText,
  fieldSubFields,
  itemsContentType,
} from '@manablox/core';
import type { Repositories } from '@manablox/db';

/** Longest search text stored per document. */
const MAX_SEARCH_TEXT = 100_000;

/** Deeper nesting is a client bug; validation refuses it. */
const MAX_DEPTH = 16;

/** Bumped when the derivation changes, so every stored search text is rebuilt once. */
const SEARCH_TEXT_VERSION = 1;

/** `instance_meta` key of the fingerprint the stored search text was built for. */
const SEARCH_TEXT_META_KEY = 'search.readRoles';

type Registry = Pick<ContentTypeRegistry, 'all' | 'fieldTypes'>;

/**
 * The text a document is found by: its fields, blocks and items included. Fields with
 * `readRoles` are left out at every level: search and `searchText` reach everyone who may list
 * the type, not only who may read the field.
 */
export function searchTextOf(
  registry: Pick<ContentTypeRegistry, 'fieldTypes' | 'tryGet'>,
  contentType: ContentTypeDefinition,
  fields: Record<string, unknown>,
): string {
  const parts: string[] = [];
  const collect = (type: ContentTypeDefinition, values: Record<string, unknown>, depth: number) => {
    if (depth > MAX_DEPTH) return;
    for (const field of type.fields) {
      if (field.readRoles?.length) continue;
      const fieldType = registry.fieldTypes.tryGet(field.type);
      if (!fieldType) continue;
      const value = values[field.name];
      const text = fieldSearchText(fieldType, value, field.settings);
      if (text) parts.push(text);
      if (fieldType.nested) {
        for (const block of fieldBlocks(fieldType, value, field.settings)) {
          const blockType = registry.tryGet(block.type);
          if (blockType?.kind === 'block') collect(blockType, block.fields, depth + 1);
        }
        continue;
      }
      const subFields = fieldSubFields(fieldType, field.settings);
      if (!subFields) continue;
      const itemType = itemsContentType(type, field, subFields);
      for (const item of fieldItems(fieldType, value, field.settings)) {
        collect(itemType, item.fields, depth + 1);
      }
    }
  };
  collect(contentType, fields, 0);
  return parts.join(' ').slice(0, MAX_SEARCH_TEXT);
}

/**
 * Which fields, at every level, have `readRoles`: the stored search text depends on that and
 * nothing else of the types. Order-independent.
 */
export function readRolesFingerprint(registry: Registry): string {
  const paths: string[] = [];
  const collect = (type: ContentTypeDefinition, prefix: string, depth: number) => {
    if (depth > MAX_DEPTH) return;
    for (const field of type.fields) {
      const path = `${prefix}/${field.name}`;
      if (field.readRoles?.length) paths.push(path);
      const fieldType = registry.fieldTypes.tryGet(field.type);
      const subFields = fieldType ? fieldSubFields(fieldType, field.settings) : null;
      if (subFields) collect(itemsContentType(type, field, subFields), path, depth + 1);
    }
  };
  // Block types are types of their own, so blocks need no walk.
  for (const type of registry.all) collect(type, type.id, 0);
  return createHash('sha256')
    .update(`${SEARCH_TEXT_VERSION}\n${paths.sort().join('\n')}`)
    .digest('hex');
}

/**
 * Rebuilds every stored search text, drafts and published projection, when the fields with
 * `readRoles` changed since it was last built (and once after an upgrade). Returns the rows
 * changed, or `null` when nothing was due. Two processes racing write the same text.
 */
export async function refreshSearchText(
  registry: ContentTypeRegistry,
  repos: Pick<Repositories, 'content' | 'instanceMeta'>,
): Promise<number | null> {
  const fingerprint = readRolesFingerprint(registry);
  if ((await repos.instanceMeta.get<string>(SEARCH_TEXT_META_KEY)) === fingerprint) return null;

  let changed = 0;
  for (const published of [false, true]) {
    for await (const rows of repos.content.searchTextBatches(published)) {
      const updates = rows.flatMap((row) => {
        const type = registry.tryGet(row.typeId);
        if (!type) return [];
        const searchText = searchTextOf(registry, type, row.fields);
        return searchText === row.searchText ? [] : [{ id: row.id, searchText }];
      });
      await repos.content.setSearchText(published, updates);
      changed += updates.length;
    }
  }
  await repos.instanceMeta.set(SEARCH_TEXT_META_KEY, fingerprint);
  return changed;
}
