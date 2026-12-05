import { builtinFieldTypes } from '@manablox/fields';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CredentialService } from '../src/credentials/service.js';
import { createServiceContext, type ServiceContext } from '../src/testing.js';

let ctx: ServiceContext;
let credentials: CredentialService;

beforeAll(async () => {
  ctx = await createServiceContext('credentials', {
    fieldTypes: builtinFieldTypes,
    contentTypes: [],
  });
  credentials = new CredentialService(ctx.manablox, ctx.repos);
});
afterAll(async () => {
  await ctx?.close();
});

const custom = (data: Record<string, string>, name = 'Trello') => ({
  name,
  kind: 'custom' as const,
  data,
});

describe('SEC-P1-5 free-form credentials', () => {
  it('show the names of their values, never the values', async () => {
    const created = await credentials.create(
      ctx.spaceId,
      custom({ apiKey: 'key-123', token: 'tok-456' }),
    );
    expect(created.data).toEqual({ apiKey: '', token: '' });
    expect((await credentials.get(ctx.spaceId, created.id)).data).toEqual({
      apiKey: '',
      token: '',
    });
    expect(JSON.stringify((await credentials.page(ctx.spaceId)).items)).not.toMatch(
      /key-123|tok-456/,
    );
    // The server side still reads them.
    expect((await credentials.resolve(ctx.spaceId, created.id)).data).toEqual({
      apiKey: 'key-123',
      token: 'tok-456',
    });
  });

  it('keep a value sent empty, take a new one and drop a name left out', async () => {
    const created = await credentials.create(
      ctx.spaceId,
      custom({ a: '1', b: '2', c: '3' }, 'Kept'),
    );
    // What the admin sends back: the names it was shown, one changed.
    await credentials.update(ctx.spaceId, created.id, custom({ a: '', b: 'two' }, 'Kept'));
    expect((await credentials.resolve(ctx.spaceId, created.id)).data).toEqual({ a: '1', b: 'two' });
  });
});

describe('SEC-M20 a headers credential', () => {
  it('holds request headers as secrets, named by valid header names', async () => {
    const created = await credentials.create(ctx.spaceId, {
      name: 'Partner API',
      kind: 'headers',
      data: { 'X-Api-Key': 'k-123', Cookie: 'sid=abc' },
    });
    expect(created.data).toEqual({ 'X-Api-Key': '', Cookie: '' });
    expect(JSON.stringify(await credentials.get(ctx.spaceId, created.id))).not.toMatch(
      /k-123|sid=abc/,
    );
    expect((await credentials.resolve(ctx.spaceId, created.id)).data).toEqual({
      'X-Api-Key': 'k-123',
      Cookie: 'sid=abc',
    });

    await expect(
      credentials.create(ctx.spaceId, {
        name: 'Broken',
        kind: 'headers',
        data: { 'Not a header': 'x' },
      }),
    ).rejects.toMatchObject({
      details: [expect.objectContaining({ key: 'credential.header.invalid' })],
    });
    await expect(
      credentials.create(ctx.spaceId, { name: 'Empty', kind: 'headers', data: {} }),
    ).rejects.toMatchObject({
      details: [expect.objectContaining({ key: 'credential.headers.required' })],
    });
  });
});

describe('SEC-L4 a sealed credential', () => {
  it('opens only in the row it was stored for', async () => {
    const source = await credentials.create(ctx.spaceId, custom({ token: 'tok-789' }, 'Source'));
    const target = await credentials.create(ctx.spaceId, custom({ token: 'other' }, 'Target'));
    const stored = await ctx.repos.credentials.findById(source.id);
    await ctx.repos.credentials.update(target.id, { data: stored?.data ?? null });
    await expect(credentials.resolve(ctx.spaceId, target.id)).rejects.toMatchObject({
      key: 'secret.undecryptable',
    });
    expect((await credentials.resolve(ctx.spaceId, source.id)).data).toEqual({ token: 'tok-789' });
  });
});
