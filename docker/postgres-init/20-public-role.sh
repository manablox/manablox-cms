#!/bin/sh
# Runs once, when the Postgres data directory is created, after 10-roles.sh. Creates the
# read-only role the public API and the site log in as: the last line of defence if any of
# their hardening is ever bypassed. The tables do not exist yet (the migrations run later, as
# the owner role), so the grant is a default privilege on every table the owner creates.
set -eu

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v owner="${DATABASE_OWNER_USER:-manablox_owner}" \
  -v public_role=manablox_public \
  -v public_password="$POSTGRES_PUBLIC_PASSWORD" \
  -v db="$POSTGRES_DB" <<'SQL'
create role :"public_role" login password :'public_password';
grant connect on database :"db" to :"public_role";
grant usage on schema public to :"public_role";
grant select on all tables in schema public to :"public_role";
alter default privileges for role :"owner" in schema public
  grant select on tables to :"public_role";
SQL
