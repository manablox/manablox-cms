import { describe, expect, it } from 'vitest';
import { type ProcedureGuard, procedureGuards, router } from '../src/index.js';

/**
 * Who may call each management procedure. A new procedure, or one whose guard changes, fails
 * here until it is added on purpose: decide whether an API key may call it.
 */

const guards = procedureGuards(router as never);
const withGuard = (guard: ProcedureGuard) =>
  Object.entries(guards)
    .filter(([, value]) => value === guard)
    .map(([path]) => path)
    .sort();

describe('SEC-P0-6 procedure guards', () => {
  it('answers anonymous callers only where the input is the credential, or nothing is secret', () => {
    expect(withGuard('public')).toEqual([
      'contentTypes.fieldTypeSettingsSchema',
      'contentTypes.fieldTypes',
      'invitations.accept',
      'invitations.preview',
      'spaces.locales',
      'users.revertEmail',
      'users.setupNeeded',
      'users.verifyEmail',
    ]);
  });

  it('lets API keys call only these procedures without a permission in a space', () => {
    // Each reads the caller's own data, or checks the caller's permissions itself.
    expect(withGuard('authed')).toEqual([
      'audit.catalog',
      'instance.plugins',
      'invitations.create',
      'invitations.list',
      'invitations.resend',
      'invitations.revoke',
      'notifications.catalog',
      'notifications.delete',
      'notifications.deleteRead',
      'notifications.list',
      'notifications.markAllRead',
      'notifications.markRead',
      'notifications.markUnread',
      'notifications.preferences',
      'notifications.setPreferences',
      'notifications.unreadCount',
      'preferences.get',
      'preferences.set',
      'roles.catalog',
      'spaces.list',
      'usage.space',
      'users.me',
    ]);
  });

  it('keeps what manages the account to a signed-in session', () => {
    expect(withGuard('session')).toEqual([
      'notifications.pushSubscribe',
      'notifications.pushSubscriptions',
      'notifications.pushUnsubscribe',
      'users.apiKeys',
      'users.changePassword',
      'users.issueApiKey',
      'users.revokeApiKey',
      'users.updateProfile',
    ]);
  });

  it('guards every other procedure by a permission or the superadmin role', () => {
    expect(guards).toMatchSnapshot();
  });
});
