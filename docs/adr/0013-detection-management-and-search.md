# ADR-0013: Detection management — Git as source of truth, PostgreSQL index, OpenSearch search

- Status: Accepted
- Date: 2026-11-21

## Context

Detection rules must be versioned and reviewed like code (pull requests,
branch protection), while the platform needs fast filtering, ATT&CK coverage,
validation results and full-text search across repositories without ever
exposing rules across tenant boundaries.

## Decision

- **Source of truth**: rule files in Git (Forgejo). The platform indexes only
  the **default branch**; other branches are validated on demand (pull request
  review endpoint) but never indexed.
- **Formats**: `sep.detection/v1` (universal metadata schema, query kept in its
  native dialect — XQL, SPL, KQL, AQL, EQL, ES|QL, YARA-L …) and Sigma (mapped
  to the same model; the Sigma document itself is the query). Unknown YAML is
  ignored. Specification: `docs/detection/README.md`, JSON Schema published
  and kept in sync by a test.
- **Parsing safety**: strict YAML 1.2, unique keys, no custom tags (unresolved
  tags are errors), alias expansion capped, single document, 256 KiB per file,
  bounded files per run.
- **Index model (PostgreSQL, RLS)**: `rules` (current state, commit SHA,
  validation, deployment status), `rule_versions` (snapshot per content change,
  immutable for the runtime role), `rule_metadata` (facets: tactics,
  techniques, telemetry, data sources, platforms, tags). Rules removed from the
  branch are soft-deleted (history kept). Rule identity = document `id` per
  repository; duplicate ids are reported and ownership is deterministic (the
  current owner keeps the id, otherwise the lexicographically first path).
- **Pipeline**: push webhook → `git.push-received` → `detection.index-repository`
  (worker). The worker indexes the branch head _at execution time_ (out-of-order
  jobs converge), skips unchanged blobs, serialises per repository with an
  advisory lock and retries otherwise. Repository lifecycle events (create,
  rename/visibility/transfer, delete, organization rename) refresh the index.
- **MITRE ATT&CK**: official STIX data compacted by
  `scripts/mitre/build-attack-catalog.mjs` (pinned version, source SHA-256),
  loaded by the idempotent seed step of the migrate container; read-only for
  the runtime role. Validation warns on unknown/revoked techniques and
  tactic/technique mismatches and derives tactics from techniques.
- **Search (OpenSearch 2.19)**: one index `sep-rules-v1` (strict mapping).
  Every query is built by `buildRuleSearchQuery`, which has no "all" scope:
  either one tenant + the caller's readable repository ids (computed with the
  same RBAC evaluator), or PUBLIC repositories. Query text is never returned by
  search. The platform uses a dedicated OpenSearch account limited to
  `sep-rules-*`.
- **Query syntax validation** belongs to the converter's parsers (Phase 4);
  Phase 3 validates structure and semantics.

## Consequences

- Rule content changes only via Git, so review and audit come from the Git
  workflow; the index is rebuildable at any time (manual reindex).
- Search is eventually consistent (seconds after a push); PostgreSQL endpoints
  are authoritative.
- Local development runs OpenSearch with HTTP TLS disabled on the internal
  network; production requires TLS and a managed or hardened cluster.
