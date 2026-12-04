import type { Principal } from '@manablox/auth';
import { ids } from '@manablox/core/testing';
import { describe, expect, it, type Mock, vi } from 'vitest';
import { notificationRouter } from '../src/routers/notification.js';
import { spaceRouter } from '../src/routers/space.js';
import { userRouter } from '../src/routers/user.js';
import { failure, invoke, mocks, principal, stubContext, superadmin } from './helpers/rpc.js';

/** A principal authenticated with an API key of the given restrictions. */
const key = (overrides: Partial<Principal> = {}): Principal =>
  principal({ viaApiKey: true, apiKeyId: 'key-1', apiKeyName: 'ci', ...overrides });

const superadminKey = (overrides: Partial<Principal> = {}): Principal =>
  key({ role: 'superadmin', email: 'root@example.com', spaces: {}, ...overrides });

const space = {
  id: ids.space,
  name: 'Site',
  machineName: 'site',
  url: 'http://localhost:3002',
  defaultLocale: 'en',
  locales: ['en'],
  settings: {},
};

/** The account procedures and an input each would otherwise accept. */
const accountCalls: Array<[string, unknown, unknown]> = [
  ['users.issueApiKey', userRouter.issueApiKey, { name: 'wider' }],
  ['users.apiKeys', userRouter.apiKeys, undefined],
  ['users.revokeApiKey', userRouter.revokeApiKey, { id: ids.otherUser }],
  ['users.updateProfile', userRouter.updateProfile, { email: 'attacker@example.com' }],
  [
    'users.changePassword',
    userRouter.changePassword,
    { currentPassword: 'unknown', password: 'a-new-password-123' },
  ],
  ['notifications.pushSubscriptions', notificationRouter.pushSubscriptions, undefined],
  [
    'notifications.pushSubscribe',
    notificationRouter.pushSubscribe,
    { endpoint: 'https://push.example.com/x', keys: { p256dh: 'p', auth: 'a' } },
  ],
  [
    'notifications.pushUnsubscribe',
    notificationRouter.pushUnsubscribe,
    { endpoint: 'https://push.example.com/x' },
  ],
];

describe('SEC-P0-6 API keys and the account they belong to', () => {
  it.each([
    ['a key restricted to content:read', key({ allowedGrants: ['content:read'] })],
    ['a key restricted to a space', key({ allowedSpaceIds: [ids.space] })],
    ['an unrestricted superadmin key', superadminKey()],
  ])('%s cannot manage the account', async (_label, caller) => {
    for (const [path, procedure, input] of accountCalls) {
      const ctx = stubContext({ principal: caller });
      const refused = await failure(invoke(procedure, input, ctx));
      expect(refused, path).toMatchObject({ code: 'FORBIDDEN', key: 'auth.sessionRequired' });
      const apiKeys = ctx.apiKeys as unknown as Record<'list' | 'issue' | 'revoke', Mock>;
      expect(apiKeys.issue, path).not.toHaveBeenCalled();
      expect(apiKeys.list, path).not.toHaveBeenCalled();
      expect(mocks(ctx).users.update, path).not.toHaveBeenCalled();
      expect(ctx.emailVerification.requestChange as Mock, path).not.toHaveBeenCalled();
    }
  });

  it('a signed-in session still issues and lists its keys', async () => {
    const ctx = stubContext({ principal: principal() });
    const apiKeys = ctx.apiKeys as unknown as Record<'list' | 'issue', Mock>;
    apiKeys.issue.mockResolvedValue({ id: 'k', name: 'ci', key: 'mbx_x_y', prefix: 'x' });
    apiKeys.list.mockResolvedValue([]);

    await invoke(userRouter.issueApiKey, { name: 'ci' }, ctx);
    await invoke(userRouter.apiKeys, undefined, ctx);

    expect(apiKeys.issue).toHaveBeenCalledWith(ids.user, 'ci', {
      expiresAt: undefined,
      spaceIds: undefined,
      permissions: null,
    });
    expect(apiKeys.list).toHaveBeenCalledWith(ids.user);
  });
});

describe('SEC-P0-6 a restricted superadmin key is no superadmin', () => {
  it.each([
    ['grants', { allowedGrants: ['content:read'] }],
    ['spaces', { allowedSpaceIds: [ids.space] }],
    ['environments', { allowedEnvironmentIds: ['00000000-0000-4000-8000-00000000e0e1'] }],
  ])('a key restricted to %s cannot create a space', async (_label, restriction) => {
    const ctx = stubContext({ principal: superadminKey(restriction) });
    const refused = await failure(invoke(spaceRouter.create, space, ctx));
    expect(refused).toMatchObject({ code: 'FORBIDDEN', key: 'auth.superadminRequired' });
    expect(mocks(ctx).spaces.create).not.toHaveBeenCalled();
  });

  it.each([
    ['an unrestricted superadmin key', superadminKey()],
    ['a superadmin session', superadmin()],
  ])('%s creates a space', async (_label, caller) => {
    const ctx = stubContext({ principal: caller });
    mocks(ctx).spaces.create.mockResolvedValue(space);
    await invoke(spaceRouter.create, space, ctx);
    expect(mocks(ctx).spaces.create).toHaveBeenCalledTimes(1);
  });

  it('a restricted superadmin key lists no other account', async () => {
    const ctx = stubContext({ principal: superadminKey({ allowedGrants: ['content:read'] }) });
    const page = vi.fn();
    mocks(ctx).users.page.mockImplementation(page);
    const refused = await failure(invoke(userRouter.list, {}, ctx));
    expect(refused.key).toBe('auth.superadminRequired');
    expect(page).not.toHaveBeenCalled();
  });
});
