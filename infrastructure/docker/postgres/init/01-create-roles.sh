#!/bin/bash
# Runs once, on first initialisation of an empty data directory
# (docker-entrypoint-initdb.d). Creates the least-privilege role model:
#
#   sep_migrator  owns the database and the public schema; runs migrations.
#   sep_app       runtime role for API/worker: DML only, not an owner,
#                 NOBYPASSRLS, so PostgreSQL RLS applies to it (Phase 1+).
#
# Passwords come from the environment; nothing is hard-coded.
set -euo pipefail

: "${SEP_MIGRATOR_PASSWORD:?SEP_MIGRATOR_PASSWORD must be set}"
: "${SEP_APP_PASSWORD:?SEP_APP_PASSWORD must be set}"

psql -v ON_ERROR_STOP=1 \
  --username "$POSTGRES_USER" \
  --dbname "$POSTGRES_DB" \
  -v migrator_pw="$SEP_MIGRATOR_PASSWORD" \
  -v app_pw="$SEP_APP_PASSWORD" \
  -v db="$POSTGRES_DB" <<'SQL'
CREATE ROLE sep_migrator LOGIN PASSWORD :'migrator_pw'
  NOSUPERUSER NOCREATEROLE CREATEDB NOREPLICATION NOBYPASSRLS;
CREATE ROLE sep_app LOGIN PASSWORD :'app_pw'
  NOSUPERUSER NOCREATEROLE NOCREATEDB NOREPLICATION NOBYPASSRLS;

ALTER DATABASE :"db" OWNER TO sep_migrator;
REVOKE ALL ON DATABASE :"db" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"db" TO sep_app;

ALTER SCHEMA public OWNER TO sep_migrator;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO sep_app;

ALTER DEFAULT PRIVILEGES FOR ROLE sep_migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO sep_app;
ALTER DEFAULT PRIVILEGES FOR ROLE sep_migrator IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO sep_app;
ALTER DEFAULT PRIVILEGES FOR ROLE sep_migrator IN SCHEMA public
  GRANT EXECUTE ON FUNCTIONS TO sep_app;
SQL
