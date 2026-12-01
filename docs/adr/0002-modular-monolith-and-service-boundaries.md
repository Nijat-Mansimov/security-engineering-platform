# ADR-0002: Modular monolith and service boundaries

- Status: Accepted
- Date: 2026-11-21

## Context

The domain (tenancy, RBAC, repositories, rules, conversions, integrations,
deployments, billing) is highly interconnected and transactional. Early
microservices would add distributed-transaction and operational cost without
benefit. Some components, however, differ in runtime or trust boundary.

## Decision

- All business logic lives in one NestJS application (**Core API**) split into
  modules with explicit public services. Modules never reach into each other's
  persistence or internals.
- Separately deployed processes:
  1. **Core API** — stateless HTTP, horizontally scalable.
  2. **Background Worker** — same codebase conventions, consumes BullMQ queues;
     scales independently of HTTP load.
  3. **Query Converter** — Python/FastAPI (parser/AST ecosystem; ADR-0006).
  4. **Git Hosting** — Forgejo (ADR-0008).
  5. **Connector Agent** — Go, runs in customer networks (Phase 5).
- The frontend is a separate application talking to the REST API only.

## Consequences

- One deployable for business logic keeps transactions local and refactoring cheap.
- Module boundaries must be enforced by review (and later by lint rules, e.g.
  dependency-cruiser) to avoid a "big ball of mud".
- The worker and API share contracts via `packages/shared-types`; they never
  import each other's source.
- Extraction of a module into a service later is possible because modules only
  communicate through service interfaces and events.
