/** Mail transports: one per instance, a built-in driver or a custom `MailTransport`. */

import { ManabloxError } from './errors.js';

/** The `From` header when neither the config nor the transport's mailbox supplies one. */
export const DEFAULT_MAIL_FROM = 'Manablox <no-reply@localhost>';

export const MAIL_DRIVERS = [
  'smtp',
  'mailpit',
  'gmail',
  'microsoft',
  'resend',
  'sendgrid',
  'postmark',
  'mailgun',
] as const;

export type MailDriver = (typeof MAIL_DRIVERS)[number];

/** Any SMTP server, by URL or by its parts. */
export interface SmtpMailTransportConfig {
  driver: 'smtp';
  /** `smtp://user:pass@host:587`, `smtps://...`, as nodemailer accepts. */
  url?: string;
  /** The parts, instead of a URL. */
  host?: string;
  /** Defaults to 465 with `secure`, 587 without. */
  port?: number;
  /** Implicit TLS; otherwise STARTTLS. */
  secure?: boolean;
  user?: string;
  password?: string;
}

/** An SMTP server as `smtpOptionsFromUrl` reads it from a URL. */
export interface SmtpUrlOptions {
  host: string;
  port: number;
  /** Implicit TLS (`smtps:`); otherwise STARTTLS. */
  secure: boolean;
  auth?: { user: string; pass: string };
}

/**
 * Reads `smtp://user:pass@host:587` or `smtps://...` into plain options. Nothing else counts:
 * no query and no fragment, since nodemailer reads a query as transport options (the sendmail
 * transport among them). Throws `mail.invalidUrl`.
 */
export function smtpOptionsFromUrl(value: string): SmtpUrlOptions {
  const invalid = (reason: string) => ManabloxError.badRequest('mail.invalidUrl', { reason });
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw invalid('unparseable');
  }
  if (url.protocol !== 'smtp:' && url.protocol !== 'smtps:') throw invalid('protocol');
  // `URL` drops an empty `?` or `#`, so the raw text is checked too.
  if (url.search || url.hash || /[?#]/.test(value)) throw invalid('options');
  if (url.pathname !== '' && url.pathname !== '/') throw invalid('path');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!host) throw invalid('host');
  const secure = url.protocol === 'smtps:';
  const port = url.port ? Number(url.port) : secure ? 465 : 587;
  let user: string;
  let pass: string;
  try {
    user = decodeURIComponent(url.username);
    pass = decodeURIComponent(url.password);
  } catch {
    throw invalid('credentials');
  }
  return { host, port, secure, ...(user ? { auth: { user, pass } } : {}) };
}

/** Mailpit's SMTP port. Development only. */
export interface MailpitMailTransportConfig {
  driver: 'mailpit';
  /** Defaults to `localhost`. */
  host?: string;
  /** Defaults to 1025. */
  port?: number;
}

/** A Google mailbox over the Gmail API, with a `gmail.send` refresh token. */
export interface GmailMailTransportConfig {
  driver: 'gmail';
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  /** The mailbox to send as. Defaults to `me`, the account the refresh token belongs to. */
  user?: string;
}

/** A Microsoft 365 mailbox over Graph `sendMail`, as an app with `Mail.Send`. */
export interface MicrosoftMailTransportConfig {
  driver: 'microsoft';
  tenantId: string;
  clientId: string;
  clientSecret: string;
  /** The mailbox that sends: its address or object id. Also the default `From`. */
  sender: string;
  /** Keep a copy in the mailbox's Sent Items. Defaults to false. */
  saveToSentItems?: boolean;
}

export interface ResendMailTransportConfig {
  driver: 'resend';
  apiKey: string;
}

export interface SendgridMailTransportConfig {
  driver: 'sendgrid';
  apiKey: string;
  /** `eu` for an account on SendGrid's EU data residency. Defaults to `global`. */
  region?: 'global' | 'eu';
}

export interface PostmarkMailTransportConfig {
  driver: 'postmark';
  serverToken: string;
  /** Defaults to `outbound`, the server's transactional stream. */
  messageStream?: string;
}

export interface MailgunMailTransportConfig {
  driver: 'mailgun';
  apiKey: string;
  /** The sending domain configured in Mailgun. */
  domain: string;
  /** `eu` for a domain in Mailgun's EU region. Defaults to `us`. */
  region?: 'us' | 'eu';
}

export type MailTransportConfig =
  | SmtpMailTransportConfig
  | MailpitMailTransportConfig
  | GmailMailTransportConfig
  | MicrosoftMailTransportConfig
  | ResendMailTransportConfig
  | SendgridMailTransportConfig
  | PostmarkMailTransportConfig
  | MailgunMailTransportConfig;

/** One message as it leaves the instance. */
export interface OutgoingMail {
  /** Absent when the config names no sender; a mailbox transport then sends as itself. */
  from?: string | undefined;
  to: string[];
  cc?: string[] | undefined;
  subject: string;
  text: string;
  html?: string | undefined;
}

/** A custom transport. `send` resolves with the provider's message id, if any. */
export interface MailTransport {
  /** For logs: `resend`, `my-provider`. */
  readonly name: string;
  send(message: OutgoingMail): Promise<{ id: string | null }>;
  close?(): void | Promise<void>;
}

export type MailTransportInput = MailTransportConfig | MailTransport;

export function isMailTransport(input: unknown): input is MailTransport {
  return (
    typeof input === 'object' &&
    input !== null &&
    typeof (input as MailTransport).send === 'function'
  );
}

/** Required options per driver. `smtp`'s url-or-host rule is checked separately. */
export const MAIL_DRIVER_REQUIRED: Record<MailDriver, readonly string[]> = {
  smtp: [],
  mailpit: [],
  gmail: ['clientId', 'clientSecret', 'refreshToken'],
  microsoft: ['tenantId', 'clientId', 'clientSecret', 'sender'],
  resend: ['apiKey'],
  sendgrid: ['apiKey'],
  postmark: ['serverToken'],
  mailgun: ['apiKey', 'domain'],
};
