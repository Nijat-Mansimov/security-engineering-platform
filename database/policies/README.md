# Row Level Security policies

RLS policies are **not** kept as separate SQL files here. Every policy is
created or changed inside a Prisma migration in `database/migrations`, so a
policy change is versioned, reviewed and applied in order together with the
table change it protects (ADR-0004).

Where to look:

- `20261121100000_identity_tenancy_rbac` — tenancy, RBAC and audit tables.
- `20261121200000_git_infrastructure` — Git instances, repositories, tokens, SSH keys.
- `20261121300000_rls_split_read_write_policies` — read (`FOR SELECT`) and
  write policies separated; writes always require the tenant context.
- `20261121400000_git_token_scopes`, `20261121410000_repository_transfer_read`
  — the transaction-local cross-tenant repository transfer policies.
- `20261121500000_detection_management` — rule tables; MITRE reference tables
  are read-only for `sep_app`.
- `20261121600000_query_converter` — converter tables; results immutable.
- `20261122000000_enterprise_integrations` — integrations, credentials,
  connectors, deployments, webhooks; SELECT-only gateway lookup policies keyed
  by `app.connector_fingerprint` / `app.connector_enrollment_hash`; approval
  workflow triggers; append-only logs, approvals and integration events.
- `20261122000100_connector_maintenance` — SECURITY DEFINER functions
  `app_stale_connectors` and `app_expired_connector_job_leases` (return only
  `(tenant_id, id)`), backed by SELECT policies for the migration role only.

Rules enforced by tests (`tests/isolation/rls.test.mjs`):

- Every table with a `tenant_id` column has RLS `ENABLE`d and `FORCE`d.
- Non-`SELECT` policies never depend on `app_current_user_id()` alone and are
  never granted to `PUBLIC`.
- The runtime role `sep_app` is not a table owner and is `NOBYPASSRLS`.

Context is set per transaction with `set_config(..., true)`; see
`database/src` (`withDbContext`, `setDbContext`, `allowRepositoryTransferTo`).
