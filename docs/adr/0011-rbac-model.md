# ADR-0011: Authorization — scoped RBAC with downward inheritance

- Status: Accepted
- Date: 2026-11-21

## Context

Permissions must be granular (`repository.write`, `rule.deploy`, …), inherit
across tenant → organization → team (→ repository in Phase 2), be manageable by
customers without enabling privilege escalation, and be enforced server-side.

## Decision

- **Catalogue**: permission keys and system roles are defined once in
  `packages/shared-types/src/rbac.ts`, seeded into `permissions`, `roles`,
  `role_permissions` by migrations, and verified equal by an integration test.
  The runtime DB role cannot modify the catalogue.
- **Assignments** (`member_roles`): a role granted to a _principal_ (user or
  team) at a _scope_ (TENANT, ORGANIZATION, TEAM; REPOSITORY in Phase 2).
  The DB enforces: role scope = assignment scope (composite FK to
  `roles(key, scope)`), exactly one principal, scope target consistent with
  scope, all references inside the same tenant (composite FKs), uniqueness.
- **Evaluation** (pure function, unit-tested): union of permissions of all
  assignments of the user and of the teams they belong to that apply to the
  resource; inheritance only flows downward.
- **Enforcement**: global guard chain `RateLimitGuard → AuthenticationGuard →
AuthorizationGuard`. Every route must declare `@Public`, `@Authenticated`,
  `@RequireTenantMember` or `@RequirePermission`; routes without a rule are
  denied at runtime and fail a metadata test. Non-members get **404**, members
  without permission **403**.
- **Anti-escalation**: a principal can grant or revoke a role only if they hold
  every permission of that role at the target scope (`canDelegate`). Owners are
  always users. The last owner cannot be removed (row-locked check to avoid
  races).

## Consequences

- Custom tenant-defined roles are not supported yet; they require a separate
  tenant-scoped role table (the catalogue stays global and immutable).
- Authorization is evaluated per request with a few indexed queries inside the
  tenant's RLS transaction; caching can be added later with explicit
  invalidation on assignment changes.
