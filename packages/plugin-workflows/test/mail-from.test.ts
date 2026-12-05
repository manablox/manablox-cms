import type { CredentialSecret } from '@manablox/core';
import { Manablox } from '@manablox/core/node';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkflowActionContext } from '../src/define/action.js';
import {
  gmailSendAction,
  mailSendAction,
  type SendMailConfig,
} from '../src/server/actions/gmail.js';
import { render } from '../src/server/template.js';

/** A From address from a run's data must not add headers to the mail (SEC-L6). */

const sent = vi.hoisted(() => ({ mails: [] as Record<string, unknown>[] }));

vi.mock('nodemailer', () => ({
  default: {
    createTransport: () => ({
      sendMail: async (mail: Record<string, unknown>) => {
        sent.mails.push(mail);
        return { messageId: '<id@test>' };
      },
      close: () => {},
    }),
  },
}));

vi.mock('@manablox/services', async (original) => ({
  ...(await original<typeof import('@manablox/services')>()),
  accessTokenFor: async () => 'gmail-token',
}));

let manablox: Manablox;

beforeAll(() => {
  manablox = new Manablox({
    database: { url: 'postgres://unused/unused' },
    auth: { secret: 'test-secret' },
  });
});

beforeEach(() => {
  sent.mails = [];
});

const INJECTED = 'bot@example.com\r\nBcc: everyone@attacker.test';

function contextFor(kind: 'smtp' | 'oauth2', from: string) {
  const credential: CredentialSecret = {
    id: 'c',
    name: 'Mail',
    slug: 'mail',
    kind,
    provider: '',
    data:
      kind === 'smtp'
        ? { url: 'smtps://bot%40example.com:s3cret@93.184.216.34:465', from: 'bot@example.com' }
        : { clientId: 'id', clientSecret: 'secret', refreshToken: 'refresh' },
  };
  const config: SendMailConfig = {
    to: ['ada@example.com'],
    cc: [],
    subject: 'Hello',
    body: 'Hi',
    html: false,
    from,
  };
  const fetch = vi.fn(
    async (_url: string, _init: RequestInit) =>
      new Response(JSON.stringify({ id: 'm1', threadId: 't1' }), { status: 200 }),
  );
  const ctx = {
    config,
    credential,
    render: (template: string) => render(template, {} as never),
    manablox,
    workflow: { id: 'w', name: 'W', spaceId: 's' },
    secret: () => {},
    fetch,
    signal: new AbortController().signal,
  } as unknown as WorkflowActionContext<SendMailConfig>;
  return { ctx, fetch };
}

/** The headers of the raw message the Gmail step posted. */
function postedHeaders(fetch: ReturnType<typeof contextFor>['fetch']): string[] {
  const body = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)) as { raw: string };
  const message = Buffer.from(body.raw, 'base64url').toString('utf8');
  return message.slice(0, message.indexOf('\r\n\r\n')).split('\r\n');
}

describe('SEC-L6 the From address of a mail step', () => {
  it('refuses one with a line break in Gmail, before anything is sent', async () => {
    const { ctx, fetch } = contextFor('oauth2', INJECTED);
    await expect(gmailSendAction.execute(ctx)).rejects.toMatchObject({
      key: 'plugins.workflows.node.mail.fromInvalid',
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('refuses one with a line break over SMTP', async () => {
    const { ctx } = contextFor('smtp', INJECTED);
    await expect(mailSendAction.execute(ctx)).rejects.toMatchObject({
      key: 'plugins.workflows.node.mail.fromInvalid',
    });
    expect(sent.mails).toEqual([]);
  });

  it('refuses a From that is no address, and one hiding a line break in the name', async () => {
    for (const from of ['not an address', 'Bot\r\nBcc: x@attacker.test <bot@example.com>']) {
      const { ctx } = contextFor('oauth2', from);
      await expect(gmailSendAction.execute(ctx), from).rejects.toMatchObject({
        key: 'plugins.workflows.node.mail.fromInvalid',
      });
    }
  });

  it('sends a named sender in one header, quoted or encoded', async () => {
    const plain = contextFor('oauth2', 'The "Shop" <shop@example.com>');
    await gmailSendAction.execute(plain.ctx);
    expect(postedHeaders(plain.fetch)).toContain('From: "The \\"Shop\\"" <shop@example.com>');

    const accented = contextFor('oauth2', 'Café <cafe@example.com>');
    await gmailSendAction.execute(accented.ctx);
    const name = Buffer.from('Café', 'utf8').toString('base64');
    expect(postedHeaders(accented.fetch)).toContain(`From: =?UTF-8?B?${name}?= <cafe@example.com>`);

    const smtp = contextFor('smtp', 'Shop <shop@example.com>');
    await mailSendAction.execute(smtp.ctx);
    expect(sent.mails[0]?.from).toEqual({ name: 'Shop', address: 'shop@example.com' });
  });

  it("leaves Gmail's own address when none is given", async () => {
    const { ctx, fetch } = contextFor('oauth2', '');
    await gmailSendAction.execute(ctx);
    expect(postedHeaders(fetch)).toContain('From: me');
  });
});
