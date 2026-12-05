import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestDatabase, type TestDatabase } from '@manablox/db/testing';
import { builtinFieldTypes } from '@manablox/fields';
import type { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { bootstrap, type ManagementRuntime, requireManagement } from '../src/bootstrap.js';
import { freshPeer } from './helpers/peer.js';

/**
 * Who reads what over the management `/graphql`: drafts and other environments only for a
 * principal allowed to read the space named by the space header, the published production
 * of that space for everyone else.
 */

const ADMIN = 'http://admin.graphql-access.test';
const PASSWORD = 'graphql-access-password-123';

let db: TestDatabase;
let dir: string;
let api: ManagementRuntime;
let app: Hono;
let spaceA: string;
let spaceB: string;
let articleId: string;
let published: { id: string };
let draft: { id: string };
let memo: { id: string };
let hiddenAsset: string;
let secondHidden: string;
let shownAsset: string;
let otherAsset: string;
const keys = {} as Record<'super' | 'memberA' | 'memberB' | 'superOnlyB' | 'articlesOnly', string>;
let ownerEmail: string;

const json = async (response: Response) => (await response.json()) as Record<string, any>;
/** The key of a refused request's first error. */
const refusal = async (response: Response) => (await json(response)).errors?.[0]?.extensions?.key;

/** A query to the management `/graphql`. */
const graphql = (query: string, headers: Record<string, string> = {}) =>
  app.request(
    '/graphql',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ query }),
    },
    freshPeer('203.0.113'),
  );

const space = (id: string) => ({ 'x-manablox-space': id });
const key = (name: keyof typeof keys) => ({ 'x-api-key': keys[name] });
const preview = { 'x-manablox-preview': '1' };
const byPermalink = (permalink: string, extra = '') =>
  `{ contentByPermalink(permalink: "${permalink}"${extra}) { id } }`;

/** The session cookie of a password sign-in. */
async function signIn(email: string): Promise<string> {
  const response = await app.request(
    '/api/auth/sign-in/email',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ADMIN },
      body: JSON.stringify({ email, password: PASSWORD }),
    },
    freshPeer('203.0.113'),
  );
  expect(response.status).toBe(200);
  return response.headers
    .getSetCookie()
    .map((line) => line.split(';')[0])
    .join('; ');
}

beforeAll(async () => {
  db = await createTestDatabase('server_graphql_access');
  dir = await mkdtemp(join(tmpdir(), 'manablox-graphql-access-'));
  api = requireManagement(
    await bootstrap({
      database: { url: db.url },
      auth: { secret: 'graphql-access-secret-0123456789', trustedOrigins: [ADMIN] },
      fieldTypes: builtinFieldTypes,
      logLevel: 'silent',
      storage: { driver: 'local', local: { path: join(dir, 'files') } },
      server: { adminUrl: ADMIN, rateLimit: false, scopes: ['rpc', 'auth', 'graphql', 'media'] },
    }),
  );
  app = await createApp(api);

  const spaces = await Promise.all(
    ['a', 'b'].map((name) =>
      api.repos.spaces.create({
        name: name.toUpperCase(),
        machineName: name,
        url: `https://${name}.test`,
        defaultLocale: 'en',
        locales: ['en'],
      }),
    ),
  );
  spaceA = (spaces[0] as { id: string }).id;
  spaceB = (spaces[1] as { id: string }).id;
  await api.repos.environments.create({
    spaceId: spaceA,
    machineName: 'staging',
    name: 'Staging',
    kind: 'staging',
  });

  const fields = [{ name: 'summary', type: 'string' }];
  articleId = (await api.contentTypes.create({ name: 'article', spaceId: spaceA, fields })).id;
  const memoId = (await api.contentTypes.create({ name: 'memo', spaceId: spaceA, fields })).id;
  const document = (typeId: string, slug: string) =>
    api.content.create({ spaceId: spaceA, typeId, title: slug, slug, fields: { summary: slug } });
  published = await document(articleId, 'news');
  await api.content.publish(spaceA, published.id);
  draft = await document(articleId, 'draft');
  memo = await document(memoId, 'memo');

  const asset = async (spaceId: string, name: string) => {
    const key = `${spaceId}/${name}.txt`;
    await api.storage.put(key, Buffer.from(name.slice(0, 4).padEnd(4)), {
      contentType: 'text/plain',
    });
    const row = await api.repos.assets.create({
      spaceId,
      driver: 'local',
      key,
      filename: `${name}.txt`,
      name,
      mimeType: 'text/plain',
      size: 4,
    });
    return row.id;
  };
  hiddenAsset = await asset(spaceA, 'hidden');
  secondHidden = await asset(spaceA, 'second');
  shownAsset = await asset(spaceA, 'shown');
  otherAsset = await asset(spaceB, 'other');
  await api.repos.assetUsages.recordPublished(published.id, spaceA, [shownAsset]);
  const otherDoc = await api.content.create({
    spaceId: spaceB,
    typeId: (await api.contentTypes.create({ name: 'page', spaceId: spaceB, fields })).id,
    title: 'Other',
    slug: 'other',
    fields: { summary: 'other' },
  });
  await api.content.publish(spaceB, otherDoc.id);
  await api.repos.assetUsages.recordPublished(otherDoc.id, spaceB, [otherAsset]);

  let seq = 0;
  const account = async (role: 'superadmin' | 'editor', spaceId?: string, spaceRole?: string) => {
    seq += 1;
    const user = await api.users.create({
      name: `Person ${seq}`,
      email: `person-${seq}@graphql-access.test`,
      password: PASSWORD,
      role,
    });
    if (spaceId && spaceRole) await api.spaces.grant(spaceId, user.id, spaceRole);
    return user;
  };
  const admin = await account('superadmin');
  const memberA = await account('editor', spaceA, 'editor');
  const memberB = await account('editor', spaceB, 'editor');
  const owner = await account('editor', spaceA, 'owner');
  ownerEmail = owner.email;
  keys.super = (await api.apiKeys.issue(admin.id, 'all')).key;
  keys.memberA = (await api.apiKeys.issue(memberA.id, 'a')).key;
  keys.memberB = (await api.apiKeys.issue(memberB.id, 'b')).key;
  keys.superOnlyB = (await api.apiKeys.issue(admin.id, 'only b', { spaceIds: [spaceB] })).key;
  keys.articlesOnly = (
    await api.apiKeys.issue(memberA.id, 'articles', { permissions: [`content:read:${articleId}`] })
  ).key;
}, 60_000);

afterAll(async () => {
  await api?.shutdown();
  await db?.drop();
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe('SEC-P1-1 management GraphQL preview', () => {
  it('reads the drafts of the space header for a member, never cached', async () => {
    const response = await graphql(byPermalink('draft'), {
      ...preview,
      ...space(spaceA),
      ...key('memberA'),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect((await json(response)).data.contentByPermalink).toEqual({ id: draft.id });
  });

  it('refuses a member of another space', async () => {
    const response = await graphql(byPermalink('draft'), {
      ...preview,
      ...space(spaceA),
      ...key('memberB'),
    });
    expect(response.status).toBe(403);
    expect(await refusal(response)).toBe('auth.forbidden');
  });

  it('SEC-P1-5 tells a member of another space nothing about the environments', async () => {
    for (const environment of ['staging', 'does-not-exist']) {
      const response = await graphql(byPermalink('draft'), {
        ...preview,
        ...space(spaceA),
        ...key('memberB'),
        'x-manablox-environment': environment,
      });
      expect(response.status, environment).toBe(403);
      expect(await refusal(response), environment).toBe('auth.forbidden');
    }
  });

  it('refuses a spaceId argument other than the space header', async () => {
    for (const headers of [{ ...preview, ...key('memberB') }, {}]) {
      const body = await json(
        await graphql(byPermalink('news', `, spaceId: "${spaceA}"`), {
          ...headers,
          ...space(spaceB),
        }),
      );
      expect(body.data?.contentByPermalink ?? null).toBeNull();
      expect(body.errors?.[0]?.extensions?.key).toBe('graphql.spaceMismatch');
    }
  });

  it('refuses a session waiting for two-factor enrolment', async () => {
    await api.twoFactor.setPolicy('admins');
    try {
      const cookie = await signIn(ownerEmail);
      const response = await graphql(byPermalink('draft'), {
        ...preview,
        ...space(spaceA),
        cookie,
      });
      expect(response.status).toBe(403);
      expect(await refusal(response)).toBe('auth.twoFactor.enrolmentRequired');
    } finally {
      await api.twoFactor.setPolicy('off');
    }
  });

  it('refuses a key restricted to another space', async () => {
    const response = await graphql(byPermalink('draft'), {
      ...preview,
      ...space(spaceA),
      ...key('superOnlyB'),
    });
    expect(response.status).toBe(403);
  });

  it('refuses preview without a principal', async () => {
    const response = await graphql(byPermalink('draft'), { ...preview, ...space(spaceA) });
    expect(response.status).toBe(401);
  });

  it('shows only the types the caller may read', async () => {
    const headers = { ...preview, ...space(spaceA), ...key('articlesOnly') };
    const page = await json(await graphql('{ contentsPage { total items { id } } }', headers));
    expect(page.errors).toBeUndefined();
    expect(page.data.contentsPage.items.map((item: { id: string }) => item.id).sort()).toEqual(
      [published.id, draft.id].sort(),
    );
    expect(page.data.contentsPage.total).toBe(2);
    expect((await json(await graphql(byPermalink('memo'), headers))).data).toEqual({
      contentByPermalink: null,
    });
    const byId = await json(await graphql(`{ content(id: "${memo.id}") { id } }`, headers));
    expect(byId.data).toEqual({ content: null });
    const typed = await json(await graphql('{ contentsPage(type: "memo") { total } }', headers));
    expect(typed.data.contentsPage.total).toBe(0);
  });

  it('needs the space header, except from an instance superadmin', async () => {
    for (const headers of [{}, key('memberA'), { ...preview, ...key('memberA') }]) {
      const response = await graphql(byPermalink('news', `, spaceId: "${spaceA}"`), headers);
      expect(response.status).toBe(400);
      expect(await refusal(response)).toBe('graphql.spaceRequired');
    }
    const named = await json(
      await graphql(byPermalink('draft', `, spaceId: "${spaceA}"`), {
        ...preview,
        ...key('super'),
      }),
    );
    expect(named.data.contentByPermalink).toEqual({ id: draft.id });
  });
});

describe('SEC-M6 anonymous management GraphQL', () => {
  it('reads only the production environment', async () => {
    const refused = await graphql(byPermalink('news'), {
      ...space(spaceA),
      'x-manablox-environment': 'staging',
    });
    expect(refused.status).toBe(401);
    const live = await graphql(byPermalink('news'), space(spaceA));
    expect((await json(live)).data.contentByPermalink).toEqual({ id: published.id });
  });

  it('reads documents and assets of the space header only, assets only once published', async () => {
    const fromB = await json(
      await graphql(
        `{ content(id: "${published.id}") { id } asset(id: "${shownAsset}") { id } }`,
        space(spaceB),
      ),
    );
    expect(fromB.data).toEqual({ content: null, asset: null });

    const fromA = await json(
      await graphql(
        `{ shown: asset(id: "${shownAsset}") { id } hidden: asset(id: "${hiddenAsset}") { id } other: asset(id: "${otherAsset}") { id } }`,
        space(spaceA),
      ),
    );
    expect(fromA.data).toEqual({ shown: { id: shownAsset }, hidden: null, other: null });
  });
});

describe('SEC-L8 management media of unpublished assets', () => {
  const media = (id: string, headers: Record<string, string> = {}, query = '') =>
    app.request(`/media/${id}/original${query}`, { headers }, freshPeer('203.0.113'));
  const rpc = (path: string, input: unknown, headers: Record<string, string>) =>
    app.request(
      `/rpc/${path}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify({ json: input }),
      },
      freshPeer('203.0.113'),
    );

  it('serves a published asset to anyone, for shared caches', async () => {
    const response = await media(shownAsset);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
  });

  it('serves an unpublished one only to a caller who may read it, kept out of shared caches', async () => {
    for (const headers of [{}, key('memberB'), key('superOnlyB')]) {
      expect((await media(hiddenAsset, headers)).status).toBe(404);
    }
    const session = { cookie: await signIn(ownerEmail), origin: ADMIN };
    for (const headers of [key('memberA'), key('super'), session]) {
      const response = await media(hiddenAsset, headers);
      expect(response.status).toBe(200);
      expect(await response.text()).toBe('hidd');
      expect(response.headers.get('cache-control')).toBe('private, max-age=3600');
    }
  });

  it('serves it with a grant issued for that asset, until the grant ends', async () => {
    const answer = await rpc(
      'assets/grants',
      { spaceId: spaceA, ids: [hiddenAsset, otherAsset] },
      key('memberA'),
    );
    expect(answer.status).toBe(200);
    const { grants, expiresAt } = (await json(answer)).json;
    // Only assets of the space.
    expect(Object.keys(grants)).toEqual([hiddenAsset]);
    expect(expiresAt).toBeGreaterThan(Date.now() + 4 * 3600_000 - 60_000);
    expect(
      (await rpc('assets/grants', { spaceId: spaceA, ids: [hiddenAsset] }, key('memberB'))).status,
    ).toBe(403);

    const granted = await media(hiddenAsset, {}, `?${grants[hiddenAsset]}`);
    expect(granted.status).toBe(200);
    expect(granted.headers.get('cache-control')).toBe('private, max-age=3600');
    // Not for another asset, not forged, not past its end.
    expect((await media(secondHidden, {}, `?${grants[hiddenAsset]}`)).status).toBe(404);
    expect((await media(hiddenAsset, {}, `?g=zzzzzz.${'A'.repeat(32)}`)).status).toBe(404);
    const ended = api.media.grant(hiddenAsset, Date.now() - 6 * 3600_000) as string;
    expect((await media(hiddenAsset, {}, `?${ended}`)).status).toBe(404);
  });

  it('grants the asset URLs of a preview, and none to a production read', async () => {
    const query = `{ hidden: asset(id: "${hiddenAsset}") { url } shown: asset(id: "${shownAsset}") { url } }`;
    const previewed = await json(
      await graphql(query, { ...preview, ...space(spaceA), ...key('memberA') }),
    );
    const url = new URL(previewed.data.hidden.url);
    expect(url.pathname).toBe(`/media/${hiddenAsset}/original`);
    expect(url.searchParams.get('g')).toBeTruthy();
    const loaded = await media(hiddenAsset, {}, url.search);
    expect(loaded.status).toBe(200);

    const live = await json(await graphql(query, space(spaceA)));
    expect(live.data.hidden).toBeNull();
    expect(new URL(live.data.shown.url).search).toBe('');
  });
});
