# ADR-0001: Record architecture decisions

- Status: Accepted
- Date: 2026-11-21

## Context

The platform is security-critical, multi-tenant and built incrementally in
phases, partly by AI agents. Decisions must be traceable and reviewable.

## Decision

Every significant architectural decision is recorded as an ADR in `docs/adr`
using the template in `0000-template.md`. Accepted ADRs are immutable; changes
are made by a new ADR that supersedes the old one.

## Consequences

- Reviewers can check changes against recorded decisions.
- A short ADR is required in the same pull request as any change of technology,
  service boundary, data ownership or security model.
