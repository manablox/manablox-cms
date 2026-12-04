/**
 * The storage layout. Uploaded assets and their variants live under `assets/`, the only prefix
 * a public storage URL may serve. Snapshots, deleted asset files, import staging and audit
 * exports live under `private/`, which only the API reads.
 */
export const ASSET_KEY_PREFIX = 'assets/';
export const PRIVATE_KEY_PREFIX = 'private/';
