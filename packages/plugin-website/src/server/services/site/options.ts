import { MIN_SECRET_LENGTH } from '@manablox/core';
import { purposeSecret } from '@manablox/core/node';

/** Settings of the website plugin, shared by the management API and the website mode. */
export interface WebsiteConfig {
  /**
   * `SITE_SECRET`, the same on the management API and the website process: the API signs
   * share links with it, the website process checks them and signs its access cookies and
   * form tokens with it. Outside production, unset, it is derived from `auth.secret`.
   */
  siteSecret?: string | undefined;
  /** The website process origin; the admin frames its design canvas there. */
  url?: string | undefined;
  /** Admin origins that may frame `/_manablox/canvas`; none by default. */
  editorOrigin?: string | string[] | undefined;
  /** `s-maxage` for pages, in seconds. Falls back to `cache.ttl`. */
  cacheTtl?: number | undefined;
  /** Per IP; falls back to `server.rateLimit`. */
  rateLimit?: { window: number; max: number } | false | undefined;
  /**
   * Form submissions. The website process forwards them to `apiUrl`; a management instance
   * with `secret` set accepts them at `POST /plugins/website/forms/submit`.
   */
  forms?:
    | {
        /** Management API origin; website processes only. */
        apiUrl?: string | undefined;
        /** Shared bearer secret, on both processes; ignored below 16 characters. */
        secret?: string | undefined;
        /** Submissions per IP; defaults to 10 per 10 minutes. */
        rateLimit?: { window: number; max: number } | undefined;
        /** Milliseconds a forward may take; defaults to 10 seconds. */
        timeout?: number | undefined;
      }
    | undefined;
}

/** Below this a forms secret is ignored and forms stay off. */
const MIN_FORMS_SECRET = 16;

/**
 * The site secret, else outside production one derived from `auth.secret`; `null` when there
 * is none, or production has one shorter than 32 characters.
 */
export function websiteSiteSecret(
  config: WebsiteConfig,
  authSecret: string | undefined,
): string | null {
  const configured = config.siteSecret;
  const production = process.env.NODE_ENV === 'production';
  if (production && configured !== undefined && configured.length < MIN_SECRET_LENGTH) return null;
  return purposeSecret(configured, authSecret, 'site') ?? null;
}

/** The forms secret when it is long enough to use. */
export function websiteFormsSecret(config: WebsiteConfig): string | null {
  const secret = config.forms?.secret ?? '';
  return secret.length >= MIN_FORMS_SECRET ? secret : null;
}
