# ADR-0019: Dedicated Forgejo instances for enterprise tenants

- Status: Accepted
- Date: 2026-11-21
- Builds on: ADR-0008, ADR-0012, ADR-0017

## Context

Enterprise tenants can require their Git data on a separate Forgejo
deployment (master prompt §6, §11). Phase 2 prepared the mapping
(`tenants.git_instance_id`, `git_instances`) and fail-closed routing, but only
the shared instance had credentials.

## Decision

- Platform operators **register** a dedicated Forgejo deployment
  (`POST /api/v1/platform/git-instances`): base URL, SSH host/port, service
  account username and token/password. The platform verifies connectivity and
  the Forgejo version before storing it. Credentials are envelope-encrypted in
  `git_instance_credentials` (global table, readable by the runtime role,
  never returned by the API).
- `GitInstanceRegistry` (`@sep/forgejo`) resolves an instance id to an
  authenticated client for API, worker and Git gateway; shared instance from
  configuration, dedicated instances from the database (cached, re-read after
  credential changes). Unknown or disabled instances fail closed (503).
- Operators **assign** a registered instance to a tenant
  (`PUT /api/v1/platform/tenants/{id}/git-instance`) when the tenant has the
  `git.dedicated_instance` entitlement and no repositories yet. Moving existing
  repositories between instances is not supported.
- Creating the Forgejo deployment itself (containers, storage, DNS, TLS) is
  infrastructure provisioning and belongs to the deployment tooling (Phase 7,
  Terraform). The platform side of provisioning — service account check,
  organizations and webhooks on first use, access synchronisation — is the same
  code path as for the shared instance.

## Consequences

- One Forgejo per enterprise tenant is possible without code changes per
  tenant; operators still have to deploy and size the instance.
- Repository migration between instances is a gap (G-GIT-12).
