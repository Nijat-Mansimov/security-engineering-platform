# ADR-0003: Monorepo tooling and dependency policy

- Status: Accepted
- Date: 2026-11-21

## Context

Several TypeScript packages/apps and two Python packages live in one
repository. Tooling must be simple for new developers and reproducible in CI
and container builds. At the time of writing newer major versions exist for
several core libraries (NestJS 12, Prisma 7/8, TypeScript 7 native compiler).

## Decision

- **npm workspaces** (npm 11, lockfile committed). The workspace order in the
  root `package.json` is topological; `npm run build --workspaces` builds
  shared packages first. No additional build orchestrator yet (Turborepo/Nx can
  be added when build time warrants it).
- **Python**: two hatchling packages (`converter/` engine, `apps/converter/`
  service) with exact-pinned runtime dependencies; a repo-level venv for dev.
- **Version policy**: exact versions in manifests; use the newest patch of a
  mature major line. Phase 0 deliberately uses NestJS 11, Prisma 6.19,
  TypeScript 5.9, BullMQ 5, Zod 4, Jest 30, ESLint 9. Upgrading to NestJS 12,
  Prisma 7 (driver adapters, new generator) and TypeScript 7 is a tracked,
  separate task with its own ADR, not done implicitly.
- **Supply chain**: `npm ci --ignore-scripts` everywhere (lifecycle scripts
  disabled); Prisma engines are fetched by an explicit `prisma generate`.
  CI runs `npm audit --omit=dev --audit-level=high`, `pip-audit` and gitleaks.
- **Temporary overrides** (root `package.json#overrides`): `effect@3.22.5` and
  `deepmerge-ts@8.0.2` replace versions pinned by `@prisma/config@6.19.3` that
  have high-severity advisories (GHSA-7589-6fvf-x4pw and a deepmerge-ts stack
  exhaustion issue). Both are used only by the Prisma CLI config loader;
  `prisma generate`, `migrate deploy/status/diff` were verified with the
  overrides. `npm ls` reports them as "invalid" — expected. Remove the overrides
  when upgrading to a Prisma release that ships fixed versions.

## Consequences

- Zero extra tooling to learn; works with stock Node/npm.
- Exact pins + lockfile make container builds reproducible.
- Major upgrades are explicit work items, which keeps Phase 0 stable but creates
  upgrade debt that must be scheduled (before Phase 7 at the latest).
