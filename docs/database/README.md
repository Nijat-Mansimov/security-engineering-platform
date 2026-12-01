# Database

PostgreSQL 17, accessed through Prisma 6. Schema: `database/prisma/schema.prisma`;
migrations: `database/migrations` (configured in `database/prisma.config.ts`).

## Roles

| Role                               | Purpose                                    | Privileges                                                                                |
| ---------------------------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------- |
| `sep_admin` (`POSTGRES_SUPERUSER`) | Bootstrap / break-glass only               | superuser — never used by services                                                        |
| `sep_migrator`                     | Runs migrations, owns DB + `public` schema | DDL, `CREATEDB` (shadow DB for `migrate dev`)                                             |
| `sep_app`                          | Runtime role for API and worker            | `CONNECT`, `USAGE` on schema, DML via default privileges; **not** an owner, `NOBYPASSRLS` |

Created by `infrastructure/docker/postgres/init/01-create-roles.sh` on first
start of an empty volume. Verified by `tests/integration` (role flags,
ownership, no access to `_prisma_migrations`, no DDL).

## Conventions

- snake_case tables/columns via `@@map`/`@map`; UUID PKs from `gen_random_uuid()`.
- `timestamptz(3)` for all timestamps; `created_at`/`updated_at` on mutable entities.
- Tenant-owned tables (Phase 1+): `tenant_id` NOT NULL, composite FKs including
  `tenant_id`, indexes leading with `tenant_id`, RLS `ENABLE` + `FORCE` with a
  policy from `database/policies` (ADR-0004).
- Soft deletion (`deleted_at`) only where lifecycle requires it (repositories,
  rules); otherwise hard delete + audit log.
- Hand-written SQL (RLS, grants, triggers) is appended to the generated
  `migration.sql` and must be idempotent-safe for shadow databases.

## Workflow

```bash
# edit database/prisma/schema.prisma, then:
make migrate-dev name=add_tenants   # generates + applies a migration as sep_migrator
make migrate-status
npm run prisma:generate             # regenerate the client (done by migrate dev too)
```

Never edit an applied migration. CI applies all migrations to a fresh database
in the integration job.

## Current tables

| Table                 | Scope             | RLS      | Purpose                                                         |
| --------------------- | ----------------- | -------- | --------------------------------------------------------------- |
| `users`               | global            | —        | Platform users (handle, profile, status)                        |
| `external_identities` | global            | —        | `(issuer, subject)` → user link for OIDC identities             |
| `tenants`             | tenant            | ✔ forced | Billing/isolation boundary (`INDIVIDUAL`, `TEAM`, `ENTERPRISE`) |
| `organizations`       | tenant            | ✔ forced | Governance unit; slug shares the global URL namespace           |
| `tenant_members`      | tenant            | ✔ forced | Membership of users in tenants                                  |
| `teams`               | tenant            | ✔ forced | Groups inside an organization (composite FK to organization)    |
| `team_members`        | tenant            | ✔ forced | Team membership (composite FKs to team and tenant member)       |
| `permissions`         | global, read-only | —        | Permission catalogue (migration-managed)                        |
| `roles`               | global, read-only | —        | System roles with scope                                         |
| `role_permissions`    | global, read-only | —        | Role → permission mapping                                       |
| `member_roles`        | tenant            | ✔ forced | Role assignments (user/team principal × tenant/org/team scope)  |
| `audit_logs`          | tenant/platform   | ✔ forced | Append-only audit trail (no UPDATE/DELETE for `sep_app`)        |
| `system_checks`       | platform          | —        | Diagnostic records written by the worker                        |

### RLS model

- Context is set per transaction by `withDbContext()` (`@sep/database`):
  `set_config('app.tenant_id', …, true)` and `set_config('app.user_id', …, true)`.
- Tenant context: only that tenant's rows are visible and writable.
- User-only context (no tenant): read-only view of the user's own memberships,
  role assignments, and the tenants/organizations they belong to.
- No context: nothing tenant-owned is visible.
- Verified by `tests/isolation/rls.test.mjs` (as `sep_app`), including a
  meta-test that every table with a `tenant_id` column has RLS enabled and forced.

### Hand-written constraints (migration `20261121100000_identity_tenancy_rbac`)

- Handle/slug format CHECKs on users, tenants, organizations, teams.
- `member_roles`: exactly one principal; scope target consistent with scope;
  `principal_key`/`scope_key` consistent with the nullable columns (used for the
  uniqueness constraint); composite FK `(role_key, scope)` → `roles(key, scope)`.
