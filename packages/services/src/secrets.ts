import { isLegacySecret, type Manablox } from '@manablox/core/node';
import { credentialContext } from './credentials/service.js';
import type { SealedDataProvider } from './data/provider.js';
import { dataProviders } from './data/registry.js';

/** A table of sealed values, named in the rotation's report. */
export interface SealedSource extends SealedDataProvider {
  name: string;
}

/** The vault's secrets. */
const CREDENTIAL_SECRETS: SealedSource = {
  name: 'credentials',
  async pending({ repos }) {
    const rows = await repos.credentials.listSealed();
    return rows.filter((row) => row.data && isLegacySecret(row.data)).length;
  },
  async rotate({ repos }, reseal) {
    let rotated = 0;
    for (const row of await repos.credentials.listSealed()) {
      if (!row.data || !isLegacySecret(row.data)) continue;
      const data = reseal(row.data, credentialContext(row.spaceId, row.id));
      await repos.credentials.update(row.id, { data });
      rotated++;
    }
    return rotated;
  },
};

/** Core's sealed values, then the plugins'. */
export function sealedSources(manablox: Pick<Manablox, 'config'>): SealedSource[] {
  return [
    CREDENTIAL_SECRETS,
    ...dataProviders(manablox).flatMap(({ kind, sealed }) =>
      sealed
        ? [
            {
              name: kind,
              pending: (context) => sealed.pending(context),
              rotate: (context, reseal) => sealed.rotate(context, reseal),
            } satisfies SealedSource,
          ]
        : [],
    ),
  ];
}
