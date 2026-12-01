# ADR-0008: Git hosting with Forgejo

- Status: Accepted (implementation Phase 2)
- Date: 2026-11-21

## Context

Implementing Git hosting (smart HTTP/SSH, packs, PRs, reviews) from scratch is
high-risk and low-value.

## Decision

- Use **Forgejo** as a separate Git hosting service. All API interactions go
  through a `ForgejoAdapter` in the Core API; Git protocol traffic
  (clone/push/pull) goes through HTTPS/SSH endpoints behind a routing layer.
- Hybrid isolation: shared Forgejo for Community/Team tenants; optional
  dedicated instances for Enterprise. Tenant-to-instance mapping lives in
  PostgreSQL (`git_instances`).
- Forgejo admin credentials are never exposed to users; permissions are
  enforced in Forgejo as well as in the platform.

## Consequences

- **Licensing**: Forgejo is GPLv3+. Running it unmodified as a separate service
  is the intended model. Any modification or redistribution (e.g. self-hosted
  enterprise bundles) requires a legal review of GPL obligations before release.
- Forgejo API versions must be pinned and tested in CI (contract tests).
