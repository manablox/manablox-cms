import type { CredentialSecret } from '@manablox/core';
import { Manablox } from '@manablox/core/node';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkflowActionContext } from '../src/define/action.js';
import { mailSendAction, type SendMailConfig } from '../src/server/actions/gmail.js';
import { render } from '../src/server/template.js';

/** The mail step hands nodemailer plain options from a checked URL, never the stored string. */

const transports = vi.hoisted(() => ({ options: [] as unknown[] }));

vi.mock('nodemailer', () => ({
  default: {
    createTransport: (options: unknown) => {
      transports.options.push(options);
      return {
        sendMail: async () => ({ messageId: '<id@test>' }),
        close: () => {},
      };
    },
  },
}));

let manablox: Manablox;
let open: Manablox;

beforeAll(() => {
  manablox = new Manablox({
    database: { url: 'postgres://unused/unused' },
    auth: { secret: 'test-secret' },
  });
  open = new Manablox({
    database: { url: 'postgres://unused/unused' },
    auth: { secret: 'test-secret' },
    net: { allowHosts: ['10.0.0.25:587'] },
  });
});

beforeEach(() => {
  transports.options = [];
});

const config: SendMailConfig = {
  to: ['ada@example.com'],
  cc: [],
  subject: 'Hello',
  body: 'Hi',
  html: false,
  from: '',
};

function contextFor(url: string, instance = manablox): WorkflowActionContext<SendMailConfig> {
  const credential: CredentialSecret = {
    id: 'c',
    name: 'Mail',
    slug: 'mail',
    kind: 'smtp',
    provider: '',
    data: { url, from: 'bot@example.com' },
  };
  return {
    config,
    credential,
    render: (template: string) => render(template, {} as never),
    manablox: instance,
    workflow: { id: 'w', name: 'W', spaceId: 's' },
    secret: () => {},
    signal: new AbortController().signal,
  } as unknown as WorkflowActionContext<SendMailConfig>;
}

describe('SEC-P0-1 mail.send with an SMTP account', () => {
  it('passes host, port, TLS and credentials as an object, nothing else', async () => {
    const result = await mailSendAction.execute(
      contextFor('smtps://bot%40example.com:s3cret@93.184.216.34:465'),
    );
    expect(result.kind).toBe('ok');
    expect(transports.options).toEqual([
      {
        host: '93.184.216.34',
        port: 465,
        secure: true,
        auth: { user: 'bot@example.com', pass: 's3cret' },
      },
    ]);
  });

  it('refuses a URL whose query would pick the sendmail transport', async () => {
    for (const url of [
      'smtp://93.184.216.34?sendmail=true&path=/usr/bin/id',
      'smtp://93.184.216.34/?transport=sendmail&path=/bin/sh&args=-c',
      'sendmail:///usr/bin/id',
    ]) {
      await expect(mailSendAction.execute(contextFor(url)), url).rejects.toMatchObject({
        key: 'mail.invalidUrl',
      });
    }
    expect(transports.options).toEqual([]);
  });

  it('refuses a server on the private network unless the instance allows it', async () => {
    for (const url of ['smtp://10.0.0.25:587', 'smtp://[::ffff:a9fe:a9fe]:25']) {
      await expect(mailSendAction.execute(contextFor(url)), url).rejects.toMatchObject({
        key: 'net.blocked',
      });
    }
    expect(transports.options).toEqual([]);

    await mailSendAction.execute(contextFor('smtp://10.0.0.25:587', open));
    expect(transports.options).toEqual([{ host: '10.0.0.25', port: 587, secure: false }]);
  });
});
