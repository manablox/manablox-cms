import { type ContentTypeInput, defineContentType } from '@manablox/core';
import { builtinFieldTypes } from '@manablox/fields';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readRolesFingerprint, refreshSearchText } from '../src/content/search-text.js';
import { createServiceContext, type ServiceContext } from '../src/testing.js';

const card = defineContentType({
  name: 'card',
  kind: 'block',
  fields: [
    { name: 'caption', type: 'string' },
    { name: 'note', type: 'string', readRoles: ['admin'] },
  ],
});

const TYPES: ContentTypeInput[] = [
  { name: 'card', kind: 'block', fields: card.fields },
  {
    name: 'dossier',
    fields: [
      { name: 'summary', type: 'string' },
      { name: 'secret', type: 'string', readRoles: ['admin'] },
      { name: 'cards', type: 'blocks', settings: { types: [card.id] } },
      {
        name: 'rows',
        type: 'repeater',
        settings: {
          // Repeater sub-fields take no `readRoles`.
          fields: [{ name: 'label', type: 'string' }],
        },
      },
    ],
  },
];

const admin = { userId: crypto.randomUUID(), roles: ['admin'] };
const editor = { userId: crypto.randomUUID(), roles: ['editor'] };

let ctx: ServiceContext;

beforeAll(async () => {
  ctx = await createServiceContext('search_text', {
    fieldTypes: builtinFieldTypes,
    contentTypes: TYPES,
  });
});
afterAll(async () => {
  await ctx?.close();
});

const fields = {
  summary: 'openingsummary',
  secret: 'topsecretword',
  cards: {
    blocks: [
      {
        blockId: crypto.randomUUID(),
        type: card.id,
        fields: { caption: 'cardcaption', note: 'blocksecretword' },
      },
    ],
  },
  rows: [{ itemId: crypto.randomUUID(), fields: { label: 'rowlabel' } }],
};

const create = (slug: string) =>
  ctx.content.create(
    {
      spaceId: ctx.spaceId,
      typeId: ctx.ids.dossier as string,
      locale: 'en',
      title: `Dossier ${slug}`,
      slug,
      fields,
    },
    admin,
  );

const searchTextOf = async (id: string) => (await ctx.repos.content.findById(id))?.searchText ?? '';

/** The stored search text of a draft or its published projection. */
async function storedText(id: string, published: boolean): Promise<string | undefined> {
  for await (const rows of ctx.repos.content.searchTextBatches(published)) {
    const row = rows.find((entry) => entry.id === id);
    if (row) return row.searchText;
  }
  return undefined;
}

describe('SEC-M4 fields with readRoles', () => {
  it('stay out of the search text, on the document and in its blocks', async () => {
    const row = await create('levels');
    const text = await searchTextOf(row.id);
    for (const word of ['openingsummary', 'cardcaption', 'rowlabel']) expect(text).toContain(word);
    for (const word of ['topsecretword', 'blocksecretword']) {
      expect(text).not.toContain(word);
    }
    const found = await ctx.content.list(
      { spaceId: ctx.spaceId, search: 'topsecretword' },
      { limit: 10, offset: 0 },
      [],
      { actor: editor },
    );
    expect(found.total).toBe(0);
  });

  it('cannot be filtered on by an actor who may not read them', async () => {
    const filter = {
      spaceId: ctx.spaceId,
      typeIds: [ctx.ids.dossier as string],
      fields: [{ name: 'secret', op: 'eq' as const, value: 'topsecretword' }],
    };
    await expect(
      ctx.content.list(filter, { limit: 10, offset: 0 }, [], { actor: editor }),
    ).rejects.toMatchObject({ key: 'query.field.notReadable' });
    const asAdmin = await ctx.content.list(filter, { limit: 10, offset: 0 }, [], {
      actor: admin,
    });
    expect(asAdmin.total).toBeGreaterThan(0);
  });

  it('leave text indexed before the fix once the search text is refreshed', async () => {
    const row = await create('stale');
    await ctx.content.publish(ctx.spaceId, row.id, admin);
    // What a write before the fix stored.
    const stale = 'openingsummary topsecretword';
    for (const published of [false, true]) {
      await ctx.repos.content.setSearchText(published, [{ id: row.id, searchText: stale }]);
    }
    expect(await storedText(row.id, false)).toBe(stale);
    expect(await storedText(row.id, true)).toBe(stale);

    const changed = await refreshSearchText(ctx.manablox.contentTypes, ctx.repos);
    expect(changed).toBeGreaterThanOrEqual(2);
    for (const published of [false, true]) {
      expect(await storedText(row.id, published)).toContain('openingsummary');
      expect(await storedText(row.id, published)).not.toContain('topsecretword');
    }

    // Nothing changed since: the stored fingerprint matches and no row is read.
    ctx.resetQueryCount();
    expect(await refreshSearchText(ctx.manablox.contentTypes, ctx.repos)).toBeNull();
    expect(ctx.queryCount()).toBe(1);
  });

  it('change the fingerprint that starts a refresh', () => {
    const before = readRolesFingerprint(ctx.manablox.contentTypes);
    const dossier = ctx.manablox.contentTypes.get(ctx.ids.dossier as string);
    const opened = {
      ...dossier,
      fields: dossier.fields.map((field) =>
        field.name === 'secret' ? { ...field, readRoles: [] } : field,
      ),
    };
    const types = ctx.manablox.contentTypes.all.map((type) =>
      type.id === dossier.id ? opened : type,
    );
    const { fieldTypes } = ctx.manablox.contentTypes;
    expect(readRolesFingerprint({ all: types, fieldTypes })).not.toBe(before);
    expect(
      readRolesFingerprint({ all: [...ctx.manablox.contentTypes.all].reverse(), fieldTypes }),
    ).toBe(before);
  });
});
