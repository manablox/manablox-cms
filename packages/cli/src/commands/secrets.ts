import { ManabloxError } from '@manablox/core';
import type { ParsedArgs } from '../args.js';

/** Where the rotation reads the `AUTH_SECRET` the stored values were encrypted with. */
const PREVIOUS_SECRET_ENV = 'ROTATE_FROM_AUTH_SECRET';

/**
 * `manablox secrets rotate`: encrypts the credentials, SSO keys and AI keys stored before
 * `SECRETS_KEY` existed again with it. Once per instance; values already rotated stay.
 */
export async function secrets(args: ParsedArgs): Promise<number> {
  const action = args.positionals[0];
  if (action !== 'rotate') {
    process.stderr.write(
      `manablox: ${action ? `unknown secrets action '${action}'` : 'secrets needs an action'}; try manablox secrets rotate\n`,
    );
    return 1;
  }

  const { loadConfig, rotateStoredSecrets } = await import('@manablox/server');
  const { config } = await loadConfig(args.options.config);
  const previous = process.env[PREVIOUS_SECRET_ENV] || config.auth?.secret;
  if (!previous) {
    process.stderr.write(
      `manablox: set ${PREVIOUS_SECRET_ENV} to the AUTH_SECRET the values were stored with\n`,
    );
    return 1;
  }

  try {
    const report = await rotateStoredSecrets(config, previous);
    for (const { name, rotated } of report) {
      process.stdout.write(`manablox: ${name}: ${rotated} encrypted with SECRETS_KEY\n`);
    }
    const total = report.reduce((sum, { rotated }) => sum + rotated, 0);
    process.stdout.write(
      total ? `manablox: rotated ${total} stored secrets\n` : 'manablox: nothing to rotate\n',
    );
    return 0;
  } catch (error) {
    if (!ManabloxError.is(error) || error.key !== 'secret.undecryptable') throw error;
    process.stderr.write(
      `manablox: the stored values do not open with that secret; set ${PREVIOUS_SECRET_ENV} to the AUTH_SECRET they were stored with\n`,
    );
    return 1;
  }
}
