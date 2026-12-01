# Architecture Decision Records

Format: [MADR-lite](0000-template.md). One decision per file, numbered, never
rewritten after acceptance — supersede with a new ADR instead.

| ADR                                                            | Title                                                                                 | Status                           |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------- | -------------------------------- |
| [0001](0001-record-architecture-decisions.md)                  | Record architecture decisions                                                         | Accepted                         |
| [0002](0002-modular-monolith-and-service-boundaries.md)        | Modular monolith and service boundaries                                               | Accepted                         |
| [0003](0003-monorepo-tooling-and-dependency-policy.md)         | Monorepo tooling and dependency policy                                                | Accepted                         |
| [0004](0004-multi-tenancy-and-row-level-security.md)           | Multi-tenancy and PostgreSQL Row Level Security                                       | Accepted, implemented in Phase 1 |
| [0005](0005-background-jobs-with-bullmq.md)                    | Background jobs with BullMQ and the job envelope                                      | Accepted                         |
| [0006](0006-query-converter-as-python-service.md)              | Query converter as a separate Python service                                          | Accepted                         |
| [0007](0007-configuration-and-secrets.md)                      | Configuration and secrets handling                                                    | Accepted                         |
| [0008](0008-git-hosting-with-forgejo.md)                       | Git hosting with Forgejo                                                              | Accepted, implementation Phase 2 |
| [0009](0009-api-conventions.md)                                | HTTP API conventions                                                                  | Accepted                         |
| [0010](0010-identity-oidc-resource-server.md)                  | Identity — OIDC resource server with a provider-independent adapter                   | Accepted                         |
| [0011](0011-rbac-model.md)                                     | Authorization — scoped RBAC with downward inheritance                                 | Accepted                         |
| [0012](0012-git-hosting-integration.md)                        | Git hosting integration — gateway, service-owned Forgejo, RBAC synchronisation        | Accepted                         |
| [0013](0013-detection-management-and-search.md)                | Detection management — Git as source of truth, PostgreSQL index, OpenSearch search    | Accepted                         |
| [0014](0014-query-converter-engine.md)                         | Query converter engine — hand-written parsers, IR, field mappings, hybrid modes       | Accepted                         |
| [0015](0015-integration-framework-and-deployment-workflow.md)  | Integration framework, credentials, deployment and approval workflow, webhooks        | Accepted                         |
| [0016](0016-connector-agent-and-gateway.md)                    | Connector agent (Go) and mTLS connector gateway                                       | Accepted                         |
| [0017](0017-commercial-layer-entitlements-metering-billing.md) | Commercial layer — plans, entitlements, metering, quotas, billing, licensing          | Accepted                         |
| [0018](0018-enterprise-identity-service-accounts-sso-scim.md)  | Enterprise identity — service accounts and API keys, SAML SSO, SCIM, MFA and sessions | Accepted                         |
| [0019](0019-dedicated-git-instances.md)                        | Dedicated Forgejo instances for enterprise tenants                                    | Accepted                         |
| [0020](0020-observability.md)                                  | Observability — OpenTelemetry tracing, Prometheus metrics, Grafana, Sentry            | Accepted                         |
| [0021](0021-production-operations.md)                          | Production operations — encrypted backups and DR, TLS, KMS, Terraform reference       | Accepted                         |
