import type { SSOUserResolutionInput } from '@better-auth/sso';
import type { SsoProviderRow } from '@manablox/db';
import { parseJson, type StoredOidc, type StoredSaml } from './stored.js';

/**
 * Whether the IdP vouched for the address it signed someone in with: the claim (OIDC,
 * `email_verified` unless the provider names another) or attribute (SAML, only when named)
 * says so. Read here: better-auth calls every address unverified unless its deprecated
 * `trustEmailVerified` switch is on, and that switch cannot name a claim per provider for SAML.
 */
export function addressVerified(row: SsoProviderRow, input: SSOUserResolutionInput): boolean {
  if (input.protocol === 'oidc') {
    const claim = parseJson<Partial<StoredOidc>>(row.oidcConfig)?.verifiedClaim || 'email_verified';
    // Some IdPs put it only in the ID token, e.g. Entra's `xms_edov`.
    return yes(input.providerClaims[claim] ?? input.verifiedIdTokenClaims[claim]);
  }
  const attribute = parseJson<StoredSaml>(row.samlConfig)?.verifiedAttribute;
  if (!attribute) return false;
  const value = input.providerAttributes[attribute];
  return yes(typeof value === 'string' ? value : value?.[0]);
}

function yes(value: unknown): boolean {
  if (value === true) return true;
  return typeof value === 'string' && ['true', '1'].includes(value.trim().toLowerCase());
}
