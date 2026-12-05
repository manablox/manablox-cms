import { ManabloxError } from '@manablox/core';
import { rotateStoredSecrets } from '@manablox/server';
import { config } from '../config.js';

// `manablox secrets rotate` for this image: encrypts the values stored before SECRETS_KEY
// again with it, reading them with ROTATE_FROM_AUTH_SECRET, else AUTH_SECRET.
const previous = process.env.ROTATE_FROM_AUTH_SECRET || config.auth?.secret;
if (!previous) {
  console.error('set ROTATE_FROM_AUTH_SECRET to the AUTH_SECRET the values were stored with');
  process.exit(1);
}

try {
  for (const { name, rotated } of await rotateStoredSecrets(config, previous)) {
    console.info(`${name}: ${rotated} encrypted with SECRETS_KEY`);
  }
} catch (error) {
  if (!ManabloxError.is(error) || error.key !== 'secret.undecryptable') throw error;
  console.error(
    'the stored values do not open with that secret; set ROTATE_FROM_AUTH_SECRET to the AUTH_SECRET they were stored with',
  );
  process.exitCode = 1;
}
