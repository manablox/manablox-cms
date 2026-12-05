/** Secret encryption for provider keys. */
export {
  decryptSecret,
  encryptSecret,
  isLegacySecret,
  resealSecret,
  secretHint,
} from '@manablox/core/node';

/** What a provider's key is bound to: one row per space, kind and slug. */
export function aiKeyContext(provider: { spaceId: string; kind: string; slug: string }): string {
  return `ai_providers:${provider.spaceId}:${provider.kind}:${provider.slug}`;
}
