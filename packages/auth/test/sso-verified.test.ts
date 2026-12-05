import type { SSOUserResolutionInput } from '@better-auth/sso';
import type { SsoProviderRow } from '@manablox/db';
import { describe, expect, it } from 'vitest';
import { addressVerified } from '../src/sso/verified.js';

const row = (config: { oidc?: object; saml?: object }) =>
  ({
    oidcConfig: config.oidc ? JSON.stringify(config.oidc) : null,
    samlConfig: config.saml ? JSON.stringify(config.saml) : null,
  }) as SsoProviderRow;

const oidc = (claims: Record<string, unknown>, idToken: Record<string, unknown> = {}) =>
  ({
    protocol: 'oidc',
    providerClaims: claims,
    verifiedIdTokenClaims: idToken,
  }) as unknown as SSOUserResolutionInput;

const saml = (attributes: Record<string, string | string[]>) =>
  ({ protocol: 'saml', providerAttributes: attributes }) as unknown as SSOUserResolutionInput;

describe('SEC-M19 whether the IdP verified the address', () => {
  it('reads email_verified for OIDC, or the claim the provider names', () => {
    expect(addressVerified(row({ oidc: {} }), oidc({ email_verified: true }))).toBe(true);
    expect(addressVerified(row({ oidc: {} }), oidc({ email_verified: 'true' }))).toBe(true);
    expect(addressVerified(row({ oidc: {} }), oidc({ email_verified: false }))).toBe(false);
    expect(addressVerified(row({ oidc: {} }), oidc({}))).toBe(false);

    const entra = row({ oidc: { verifiedClaim: 'xms_edov' } });
    expect(addressVerified(entra, oidc({ email_verified: true }))).toBe(false);
    // Only in the ID token.
    expect(addressVerified(entra, oidc({}, { xms_edov: true }))).toBe(true);
  });

  it('reads only a named attribute for SAML', () => {
    const named = row({ saml: { verifiedAttribute: 'emailVerified' } });
    expect(addressVerified(named, saml({ emailVerified: 'true' }))).toBe(true);
    expect(addressVerified(named, saml({ emailVerified: ['1', '0'] }))).toBe(true);
    expect(addressVerified(named, saml({ emailVerified: 'false' }))).toBe(false);
    expect(addressVerified(named, saml({}))).toBe(false);
    // Nothing named: no attribute counts, not even one called email_verified.
    expect(addressVerified(row({ saml: {} }), saml({ email_verified: 'true' }))).toBe(false);
  });
});
