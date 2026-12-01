# Migrations

Prisma Migrate migrations (configured in `../prisma.config.ts`).

* Create: `make migrate-dev name=<change>` (runs `prisma migrate dev` as `sep_migrator`).
* Apply: `make migrate` / the `migrate` Compose service (`prisma migrate deploy`).
* Never edit an applied migration; add a new one.
* Hand-written SQL (RLS policies, grants, functions) is appended to the
  generated `migration.sql` and reviewed like code.
