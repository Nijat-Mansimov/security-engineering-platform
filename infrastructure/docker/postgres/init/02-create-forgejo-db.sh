#!/bin/bash
# Separate database and role for Forgejo (Git hosting). Forgejo's role has no
# access to the platform database and vice versa.
set -euo pipefail

: "${FORGEJO_DB_PASSWORD:?FORGEJO_DB_PASSWORD must be set}"

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v forgejo_pw="$FORGEJO_DB_PASSWORD" <<'SQL'
CREATE ROLE forgejo LOGIN PASSWORD :'forgejo_pw' NOSUPERUSER NOCREATEROLE NOCREATEDB NOBYPASSRLS;
CREATE DATABASE forgejo OWNER forgejo ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C' TEMPLATE template0;
REVOKE ALL ON DATABASE forgejo FROM PUBLIC;
SQL
