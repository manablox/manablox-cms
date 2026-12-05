/** Dependency ranges the scaffolds write; `test/versions.test.ts` holds them to the workspace catalog. */
export const VERSIONS = {
  // The engines floor (`node >=24`), not the repo's newer Node.
  '@types/node': '^24.0.0',
  typescript: '^7.0.2',
  vite: '^8.4.1',
  vue: '^3.5.47',
  'vue-router': '^5.6.1',
  'vue-tsc': '3.3.11',
  '@vitejs/plugin-vue': '^6.1.1',
  astro: '^7.4.14',
  '@astrojs/check': '^0.9.10',
  // Not in the catalog.
  '@astrojs/node': '^11.1.5',
  react: '^19.2.0',
  'react-dom': '^19.2.0',
  '@types/react': '^19.2.0',
  '@types/react-dom': '^19.2.0',
  '@vitejs/plugin-react': '^5.0.0',
  express: '^5.1.0',
  '@types/express': '^5.0.0',
} as const;

/**
 * The pnpm a created project pins in `packageManager`, so `scripts/lockfile.sh`, the image and
 * the host install with one version; the newest release when this CLI was built.
 */
export const PNPM_VERSION = '12.26.0';

/** Catalog entries the scaffolds deliberately stay below. */
export const BELOW_CATALOG: readonly (keyof typeof VERSIONS)[] = ['@types/node'];

/** `vue-tsc` and `astro check` drive TypeScript's JS API, which 7.x lacks; as the named catalogs. */
export const TYPESCRIPT_FOR = {
  vue: '^5.9.3',
  astro: '^6.0.3',
} as const;
