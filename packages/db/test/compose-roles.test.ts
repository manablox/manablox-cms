import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const DOCKER = join(import.meta.dirname, '../../../docker');
const compose = readFileSync(join(DOCKER, 'compose.yml'), 'utf8');

/** One service's block of the production compose file, up to the next service. */
function service(name: string): string {
  const lines = compose.split('\n');
  const start = lines.indexOf(`  ${name}:`);
  if (start < 0) throw new Error(`no service ${name}`);
  const end = lines.findIndex((line, index) => index > start && /^ {2}[a-z][\w-]*:$/.test(line));
  return lines.slice(start, end < 0 ? undefined : end).join('\n');
}

describe('the production compose file', () => {
  it('SEC-M10 gives the owner credentials only to the migration step', () => {
    expect(service('migrate')).toContain('MIGRATION_DATABASE_URL: *owner-database-url');
    for (const name of ['api', 'public-api', 'site']) {
      expect(service(name), name).not.toMatch(/MIGRATION_DATABASE_URL|owner-database-url/);
    }
  });

  it('SEC-M11 connects the processes that only read as a read-only role', () => {
    for (const name of ['public-api', 'site']) {
      const url = service(name).match(/^ {6}DATABASE_URL: (.+)$/m)?.[1] ?? '';
      expect(url, name).toContain(`manablox_public:\${POSTGRES_PUBLIC_PASSWORD`);
      expect(url, name).not.toMatch(/DATABASE_APP_|DATABASE_OWNER_/);
    }
    expect(service('postgres')).toContain(
      `POSTGRES_PUBLIC_PASSWORD: \${POSTGRES_PUBLIC_PASSWORD:?set POSTGRES_PUBLIC_PASSWORD}`,
    );

    const init = readdirSync(join(DOCKER, 'postgres-init'))
      .sort()
      .map((file) => readFileSync(join(DOCKER, 'postgres-init', file), 'utf8'))
      .join('\n');
    expect(init).toMatch(/create role :"public_role" login password :'public_password'/);
    expect(init).toMatch(
      /alter default privileges for role :"owner" in schema public\s+grant select on tables to :"public_role"/,
    );
    expect(init).not.toMatch(/grant (insert|update|delete|all)[^;]*public_role/i);
  });
});
