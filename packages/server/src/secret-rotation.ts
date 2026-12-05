import { SSO_SECRETS } from '@manablox/auth';
import type { ManabloxConfig } from '@manablox/core';
import {
  decryptLegacySecret,
  encryptSecret,
  isLegacySecret,
  type Manablox,
} from '@manablox/core/node';
import type { Repositories } from '@manablox/db';
import { type SealedSource, sealedSources } from '@manablox/services';
import { openInstance } from './instance.js';

type RotationRuntime = { manablox: Manablox; repos: Repositories };

function sources(manablox: Manablox): SealedSource[] {
  return [...sealedSources(manablox), SSO_SECRETS];
}

/** How many stored secrets wait for `manablox secrets rotate`. */
export async function pendingSecrets({ manablox, repos }: RotationRuntime): Promise<number> {
  let pending = 0;
  for (const source of sources(manablox)) pending += await source.pending({ manablox, repos });
  return pending;
}

/**
 * Encrypts every stored secret from before the rotation again: read with the `AUTH_SECRET` it
 * was stored with, written with `secrets.key` and bound to its place. One transaction per
 * source; values already rotated are left alone, so a run that stopped can run again.
 */
async function rotateSecrets(
  { manablox, repos }: RotationRuntime,
  previousAuthSecret: string,
): Promise<Array<{ name: string; rotated: number }>> {
  const key = manablox.config.secrets.key ?? '';
  const reseal = (stored: string, context: string): string =>
    isLegacySecret(stored)
      ? encryptSecret(decryptLegacySecret(stored, previousAuthSecret), key, context)
      : stored;
  const report: Array<{ name: string; rotated: number }> = [];
  for (const source of sources(manablox)) {
    const rotated = await repos.transaction((tx) => source.rotate({ manablox, repos: tx }, reseal));
    report.push({ name: source.name, rotated });
  }
  return report;
}

/**
 * `manablox secrets rotate`: opens the instance's database without starting it (no schedules,
 * jobs or setup link, nor the start's note that asks for this very command), rotates, closes.
 */
export async function rotateStoredSecrets(
  config: ManabloxConfig,
  previousAuthSecret: string,
): Promise<Array<{ name: string; rotated: number }>> {
  const { manablox, handle, repos } = await openInstance({
    ...config,
    server: { ...config.server, mode: 'management' },
  });
  try {
    return await rotateSecrets({ manablox, repos }, previousAuthSecret);
  } finally {
    await handle.close();
  }
}
