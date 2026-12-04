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
