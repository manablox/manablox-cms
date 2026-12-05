import { decryptSecret, isLegacySecret } from '@manablox/core/node';
import type { Repositories, SsoProviderRow } from '@manablox/db';
import { ssoSecretContext } from './context.js';
import { parseJson, type StoredOidc, type StoredSaml } from './stored.js';

/** Decrypts the client secret inside a stored OIDC config. */
function revealOidc(config: string, providerId: string, secret: string): string {
  const parsed = parseJson<Partial<StoredOidc>>(config);
  if (!parsed?.clientSecret) return config;
  try {
    const context = ssoSecretContext(providerId, 'clientSecret');
    return JSON.stringify({
      ...parsed,
      clientSecret: decryptSecret(parsed.clientSecret, secret, context),
    });
  } catch {
    return config;
  }
}

/** The adapter methods that read or write provider rows. */
interface SsoAdapter {
  findOne(args: { model: string }): Promise<unknown>;
  findMany(args: { model: string }): Promise<unknown[]>;
  update(args: { model: string }): Promise<unknown>;
  transaction?: ((cb: (trx: SsoAdapter) => Promise<unknown>) => Promise<unknown>) | undefined;
}

/** Decrypts the SP private key inside a stored SAML config, for signing and decryption. */
function revealSaml(config: string, providerId: string, secret: string): string {
  const parsed = parseJson<StoredSaml>(config);
  if (!parsed?.spMetadata?.privateKey) return config;
  try {
    const context = ssoSecretContext(providerId, 'privateKey');
    const privateKey = decryptSecret(parsed.spMetadata.privateKey, secret, context);
    const encrypted = parsed.idpMetadata?.isAssertionEncrypted === true;
    return JSON.stringify({
      ...parsed,
      spMetadata: {
        ...parsed.spMetadata,
        privateKey,
        ...(encrypted ? { encPrivateKey: privateKey } : {}),
      },
    });
  } catch {
    return config;
  }
}

function revealRow(row: unknown, secret: string): unknown {
  const { providerId, oidcConfig, samlConfig } = (row ?? {}) as {
    providerId?: unknown;
    oidcConfig?: unknown;
    samlConfig?: unknown;
  };
  if (typeof providerId !== 'string') return row;
  if (typeof oidcConfig === 'string') {
    return { ...(row as object), oidcConfig: revealOidc(oidcConfig, providerId, secret) };
  }
  if (typeof samlConfig === 'string') {
    return { ...(row as object), samlConfig: revealSaml(samlConfig, providerId, secret) };
  }
  return row;
}

/** An adapter handing better-auth provider rows with their client secret and SP key decrypted. */
function revealingAdapter<A extends object>(adapter: A, secret: string): A {
  return new Proxy(adapter, {
    get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver);
      if (typeof value !== 'function') return value;
      const call = value as (...args: unknown[]) => Promise<unknown>;
      if (key === 'findOne' || key === 'update') {
        return async (args: { model: string }) => {
          const row = await call.call(target, args);
          return args.model === 'ssoProvider' ? revealRow(row, secret) : row;
        };
      }
      if (key === 'findMany') {
        return async (args: { model: string }) => {
          const rows = (await call.call(target, args)) as unknown[];
          return args.model === 'ssoProvider' ? rows.map((row) => revealRow(row, secret)) : rows;
        };
      }
      if (key === 'transaction') {
        return (cb: (trx: SsoAdapter) => Promise<unknown>) =>
          call.call(target, (trx: SsoAdapter) => cb(revealingAdapter(trx, secret)));
      }
      return call.bind(target);
    },
  });
}

/** Wraps a better-auth adapter factory so provider secrets are decrypted when read. */
export function withSsoSecrets<F extends (...args: never[]) => object>(
  factory: F,
  secret: string,
): F {
  return ((...args: Parameters<F>) => revealingAdapter(factory(...args), secret)) as F;
}

/** The sealed values of a provider row that wait for the rotation, with their place. */
function legacyOf(row: SsoProviderRow) {
  const oidc = parseJson<Partial<StoredOidc>>(row.oidcConfig);
  const saml = parseJson<StoredSaml>(row.samlConfig);
  const clientSecret = oidc?.clientSecret;
  const privateKey = saml?.spMetadata?.privateKey;
  return {
    oidc: oidc && clientSecret && isLegacySecret(clientSecret) ? { oidc, clientSecret } : null,
    saml: saml && privateKey && isLegacySecret(privateKey) ? { saml, privateKey } : null,
  };
}

/** SSO client secrets and SP keys, for the start's count and `manablox secrets rotate`. */
export const SSO_SECRETS = {
  name: 'sso providers',
  async pending({ repos }: { repos: Repositories }): Promise<number> {
    let count = 0;
    for (const row of await repos.ssoProviders.list()) {
      const legacy = legacyOf(row);
      count += (legacy.oidc ? 1 : 0) + (legacy.saml ? 1 : 0);
    }
    return count;
  },
  async rotate(
    { repos }: { repos: Repositories },
    reseal: (stored: string, context: string) => string,
  ): Promise<number> {
    let rotated = 0;
    for (const row of await repos.ssoProviders.list()) {
      const { oidc, saml } = legacyOf(row);
      if (oidc) {
        const context = ssoSecretContext(row.providerId, 'clientSecret');
        const clientSecret = reseal(oidc.clientSecret, context);
        await repos.ssoProviders.update(row.id, {
          oidcConfig: JSON.stringify({ ...oidc.oidc, clientSecret }),
        });
        rotated++;
      }
      if (saml) {
        const context = ssoSecretContext(row.providerId, 'privateKey');
        const privateKey = reseal(saml.privateKey, context);
        await repos.ssoProviders.update(row.id, {
          samlConfig: JSON.stringify({
            ...saml.saml,
            spMetadata: { ...saml.saml.spMetadata, privateKey },
          }),
        });
        rotated++;
      }
    }
    return rotated;
  },
};
