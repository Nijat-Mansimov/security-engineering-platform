# API conventions

See ADR-0009 for the rationale. OpenAPI: `GET /api/docs/openapi.json` (when
`SWAGGER_ENABLED=true`).

## Base path and versioning

`/api/v1/...` on every HTTP service (Core API and Query Converter).

## Correlation

Clients may send `x-request-id` (`[A-Za-z0-9._:-]{1,128}`); otherwise the server
generates a UUID. The value is returned in the `x-request-id` response header,
included in every log line and propagated to background jobs.

## Error envelope

```json
{
  "error": {
    "code": "VALIDATION_FAILED",
    "message": "Request validation failed",
    "requestId": "8f9c2a6e-...",
    "details": [{ "field": "name", "message": "name must be a string" }]
  }
}
```

| HTTP | `code`                                       |
| ---- | -------------------------------------------- |
| 400  | `BAD_REQUEST`, `VALIDATION_FAILED`           |
| 401  | `UNAUTHENTICATED`                            |
| 403  | `FORBIDDEN`                                  |
| 404  | `NOT_FOUND`                                  |
| 409  | `CONFLICT`                                   |
| 413  | `PAYLOAD_TOO_LARGE`                          |
| 429  | `RATE_LIMITED`                               |
| 500  | `INTERNAL_ERROR` (message is always generic) |
| 503  | `SERVICE_UNAVAILABLE`                        |
| 504  | `JOB_TIMEOUT`                                |

## Authentication and authorization

- `Authorization: Bearer <OIDC access token>` on every endpoint except health
  and diagnostics. Missing/invalid token → `401` with `WWW-Authenticate: Bearer`.
- Tenant resources are addressed as `/tenants/{tenantId}/...`. A caller who is
  not an active member gets **404** (existence is not revealed); a member
  without the required permission gets **403**.
- Rate limit: per client IP, fixed window (`RATE_LIMIT_MAX_REQUESTS` per
  `RATE_LIMIT_WINDOW_SECONDS`, default 300/60 s) → `429` + `Retry-After`.

## Pagination

List endpoints accept `limit` (1–100, default 20) and `cursor` (opaque) and
return `{ "items": [...], "nextCursor": "..." | null }`. Order is creation
time ascending (audit log: descending).

## Phase 6 endpoints (commercial layer, enterprise identity)

Guide: [docs/commercial](../commercial/README.md). `T` = `/tenants/{tenantId}`.

| Method             | Path                                                                     | Access                                    |
| ------------------ | ------------------------------------------------------------------------ | ----------------------------------------- |
| GET                | `/plans`                                                                 | authenticated                             |
| GET                | `T/subscription`, `T/usage`                                              | `subscription.read`                       |
| POST               | `T/subscription/plan-change`, `…/cancel`, `…/resume`                     | `tenant.billing.manage`                   |
| POST               | `/billing/webhooks/{provider}`                                           | provider signature                        |
| GET, POST          | `T/service-accounts`                                                     | `service_account.manage`                  |
| GET, PATCH, DELETE | `T/service-accounts/{id}`                                                | `service_account.manage`                  |
| GET, POST          | `T/service-accounts/{id}/api-keys`                                       | `service_account.manage` (key shown once) |
| POST               | `T/service-accounts/{id}/api-keys/{keyId}/rotate`, `…/revoke`            | `service_account.manage`                  |
| GET, PUT, DELETE   | `T/sso-connection`                                                       | `tenant.sso.manage`                       |
| GET, PUT           | `T/security-policy`                                                      | `tenant.security.manage`                  |
| GET, POST          | `T/scim-tokens`; POST `T/scim-tokens/{id}/revoke`                        | `tenant.scim.manage`                      |
| GET, POST          | `/users/me/sessions`, `/users/me/sessions/revoke`                        | authenticated                             |
| *                  | `/scim/v2/{ServiceProviderConfig,ResourceTypes,Users,Groups}`            | SCIM token                                |
| *                  | `/platform/**` (plans, tenants, subscriptions, overrides, git-instances) | platform operator                         |

Authentication: OIDC access tokens (humans) or `Authorization: Bearer
sep_key_…` (service accounts). New error codes: `QUOTA_EXCEEDED` (402 limits,
429 API quota), `FEATURE_NOT_AVAILABLE`, `SSO_REQUIRED`, `MFA_REQUIRED`,
`IDENTITY_PROVIDER_ERROR`. Quota/feature errors carry the entitlement key in
`error.details`.

## Phase 5 endpoints (integrations, connectors, deployments, webhooks)

`O` = `/tenants/{tenantId}/organizations/{organizationId}`. Guide:
[docs/integrations](../integrations/README.md).

| Method             | Path                                              | Permission                                          | Notes                                                        |
| ------------------ | ------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------ |
| GET                | `/integrations/providers`                         | authenticated                                       | Registry: capabilities, dialects, config schema              |
| GET, POST          | `O/integrations`                                  | `integration.read` / `integration.manage`           | Config validated per provider; DIRECT base URLs SSRF-checked |
| GET, PATCH, DELETE | `O/integrations/{id}`                             | read / manage                                       | PATCH needs `version`; DELETE refused when deployments exist |
| PUT, DELETE        | `O/integrations/{id}/credential`                  | manage                                              | Write-only; DIRECT only; envelope-encrypted                  |
| POST               | `O/integrations/{id}/health-check`                | manage                                              | 202; result in `health` and `events`                         |
| GET                | `O/integrations/{id}/events`                      | read                                                | Append-only history                                          |
| GET, POST          | `O/connectors`                                    | `connector.read` / `connector.manage`               |                                                              |
| GET, PATCH, DELETE | `O/connectors/{id}`                               | read / manage                                       | GET includes instances and health                            |
| POST               | `O/connectors/{id}/enrollment-tokens`             | manage                                              | Token shown once (`sep_cet_…`)                               |
| POST               | `O/connectors/{id}/instances/{instanceId}/revoke` | manage                                              | Effective on the next agent request                          |
| GET                | `O/connectors/{id}/jobs`                          | read                                                |                                                              |
| GET, PUT           | `O/deployment-policy`                             | `deployment.read` / `deployment_policy.manage`      | No policy = no deployments                                   |
| GET, POST          | `O/deployments`                                   | `deployment.read` / `rule.deploy` on the repository | POST 202, `Idempotency-Key`                                  |
| GET                | `O/deployments/{id}`, `O/deployments/{id}/logs`   | read                                                |                                                              |
| POST               | `O/deployments/{id}/approve`, `…/reject`          | `deployment.approve`                                | No self-approval for production                              |
| POST               | `O/deployments/{id}/cancel`                       | requester or approver                               | Only while `PENDING_APPROVAL`                                |
| POST               | `O/deployments/{id}/rollback`                     | `rule.deploy` on the repository                     | New deployment through the same approvals                    |
| GET, POST          | `O/webhooks`                                      | `webhook.read` / `webhook.manage`                   | Secret shown once                                            |
| GET, PATCH, DELETE | `O/webhooks/{id}`                                 | read / manage                                       |                                                              |
| POST               | `O/webhooks/{id}/rotate-secret`, `…/ping`         | manage                                              |                                                              |
| GET                | `O/webhooks/{id}/deliveries`                      | read                                                |                                                              |

Connector gateway (separate process, mTLS, `https://…:18443` locally): `POST
/connector/v1/enroll` (token + CSR, no client certificate), `POST
/connector/v1/renew`, `POST /connector/v1/heartbeat`, `GET
/connector/v1/integrations`, `POST /connector/v1/jobs/lease`, `POST
/connector/v1/jobs/{id}/result`, `GET /connector/v1/update`, `GET
/connector/v1/update/artifact`, `GET /connector/v1/health`.

New error codes: `DEPLOYMENT_POLICY_REQUIRED`, `RULE_NOT_DEPLOYABLE`,
`CAPABILITY_NOT_SUPPORTED`, `APPROVAL_NOT_ALLOWED`, `DESTINATION_NOT_ALLOWED`,
`QUEUE_UNAVAILABLE`.

## Phase 4 endpoints (query conversion)

Organization-scoped (`O` = `/api/v1/tenants/{t}/organizations/{o}`). Conversions
run asynchronously: `POST` answers `202` with the stored conversion
(`status: QUEUED`); poll `GET …/conversions/{id}` until `SUCCEEDED`,
`SUCCEEDED_WITH_WARNINGS` or `FAILED`. Result fields: see
[docs/converter](../converter/README.md).

| Method             | Path                                                                                                                       | Permission                                                       |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| GET                | `/api/v1/conversions/dialects`                                                                                             | authenticated                                                    |
| POST               | `O/conversions` `{sourceDialect, targetDialect, query \| rule:{repositoryId, ruleId}, mode, fieldMappingSetId?, options?}` | `conversion.create` (+ `repository.read` for `rule`)             |
| GET                | `O/conversions?status=&limit=&cursor=`                                                                                     | `conversion.read` (newest first)                                 |
| GET                | `O/conversions/{id}`                                                                                                       | `conversion.read`                                                |
| POST               | `O/conversions/validate-query` `{dialect, query, options?}`                                                                | `conversion.create` (synchronous, nothing stored)                |
| GET / POST         | `O/field-mappings`                                                                                                         | `conversion.read` / `field_mapping.manage`                       |
| GET / PUT / DELETE | `O/field-mappings/{id}`                                                                                                    | `conversion.read` / `field_mapping.manage` (PUT needs `version`) |

- **Idempotency**: `POST O/conversions` accepts `Idempotency-Key`
  (`[A-Za-z0-9._:-]{1,128}`, scoped to workspace + user). The same key with
  the same request returns the original conversion with
  `Idempotent-Replayed: true`; the same key with a different request →
  `409 IDEMPOTENCY_KEY_REUSED`.
- `503 CONVERTER_UNAVAILABLE` when the converter cannot be reached for
  synchronous calls; queued conversions are retried by the worker (4
  attempts) and then fail with `errorCode: converter.unavailable`.
- Unsupported dialect in `validate-query` → `422`.
- Field mapping sets are validated structurally by the API and semantically
  by the converter at conversion time (`error.code: mapping.invalid`).

## Phase 3 endpoints (detection)

| Method | Path                                                                                                      | Access                                              |
| ------ | --------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| GET    | `/tenants/{t}/repositories/{r}/rules?severity=&status=&validationStatus=&technique=&tactic=&language=&q=` | `repository.read`                                   |
| GET    | `…/rules/{ruleId}`, `…/rules/{ruleId}/versions`                                                           | `repository.read`                                   |
| GET    | `…/rules/index-status`                                                                                    | `repository.read`                                   |
| POST   | `…/rules/validate` `{content}`                                                                            | `repository.read` (stateless)                       |
| GET    | `…/rules/validation?ref=`                                                                                 | `repository.read` (branch scan, nothing persisted)  |
| POST   | `…/rules/reindex`                                                                                         | `repository.admin` → 202                            |
| GET    | `/tenants/{t}/rules/search?q=&technique=&tactic=&severity=&…`                                             | workspace member; only readable repositories        |
| GET    | `/tenants/{t}/rules/coverage?repositoryId=`                                                               | workspace member; ATT&CK matrix over readable rules |
| GET    | `/rules/search`                                                                                           | authenticated; PUBLIC repositories only             |
| GET    | `/mitre/tactics`, `/mitre/techniques?q=&tactic=`                                                          | authenticated                                       |

## Phase 2b endpoints (Git collaboration extras)

| Method                      | Path                                                                                 | Access                                             |
| --------------------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------- |
| POST                        | `/tenants/{t}/repositories/{r}/transfer` `{tenantId, organizationId}`                | `repository.admin` + `repository.create` on target |
| POST                        | `/tenants/{t}/organizations/{o}/rename` `{slug}`                                     | `organization.manage` (not personal workspaces)    |
| GET / POST / PATCH / DELETE | `…/{r}/labels[/{id}]`                                                                | read / `repository.write`                          |
| PUT                         | `…/{r}/issues/{n}/labels` `{labelIds}`, `…/{r}/issues/{n}/milestone` `{milestoneId}` | `repository.write`                                 |
| GET / POST / PATCH / DELETE | `…/{r}/milestones[/{id}]`                                                            | read / `repository.write`                          |
| GET / POST / DELETE         | `…/{r}/tags` (`DELETE ?name=`)                                                       | read / `repository.write`                          |
| GET / POST / PATCH / DELETE | `…/{r}/releases[/{id}]`                                                              | read / `repository.write`                          |
| GET                         | `…/{r}/wiki/pages`, `…/{r}/wiki/page?page=`                                          | `repository.read`                                  |
| POST / PUT / DELETE         | `…/{r}/wiki/pages`, `…/{r}/wiki/page?page=`                                          | `repository.write`                                 |
| GET / PUT / DELETE          | `…/{r}/star`, `…/{r}/subscription`; GET `…/stargazers`, `…/watchers`                 | `repository.read`                                  |
| GET / PATCH / POST          | `/users/me/notifications[/{id}]`, `/users/me/notifications/mark-all-read`            | authenticated                                      |

## Phase 2 endpoints (Git)

Repository routes use `/api/v1/tenants/{tenantId}/repositories/{repositoryId}/…`
and require a repository-scoped permission (inherited from tenant/organization
roles or granted with `scopeType: "REPOSITORY"` role assignments). Members of
other workspaces get 404; any authenticated user may _read_ PUBLIC repositories
(403 for anything else). Lists proxied from Git use the same `limit`/`cursor`
contract.

| Method               | Path                                              | Access                                                                                    |
| -------------------- | ------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| POST / GET           | `/tenants/{t}/organizations/{o}/repositories`     | `repository.create` / `organization.read`                                                 |
| GET                  | `/repositories/by-path/{owner}/{name}`            | authenticated (own workspaces + public)                                                   |
| GET / PATCH / DELETE | `/tenants/{t}/repositories/{r}`                   | `repository.read` / `repository.admin` / `repository.delete`                              |
| POST                 | `…/{r}/archive`, `…/{r}/unarchive`                | `repository.admin`                                                                        |
| POST                 | `…/{r}/forks` `{tenantId, organizationId, name?}` | read on source + `repository.create` on target; private repos only within their workspace |
| GET / POST / DELETE  | `…/{r}/branches` (`DELETE ?name=`)                | `repository.read` / `repository.write`                                                    |
| GET                  | `…/{r}/commits?ref=`                              | `repository.read`                                                                         |
| GET / PUT / DELETE   | `…/{r}/branch-protections` (`DELETE ?pattern=`)   | `repository.read` / `repository.admin`                                                    |
| GET / POST           | `…/{r}/pulls`                                     | `repository.read` / `pull_request.create`                                                 |
| GET / PATCH          | `…/{r}/pulls/{n}`                                 | `repository.read` / `pull_request.create` (+ Forgejo: author or writer)                   |
| POST                 | `…/{r}/pulls/{n}/merge` `{method}`                | `repository.write` (+ Forgejo: protection, approvals) → 409 `MERGE_CONFLICT`              |
| GET                  | `…/{r}/pulls/{n}/files`                           | `repository.read`                                                                         |
| GET / POST           | `…/{r}/pulls/{n}/reviews` (inline `comments[]`)   | `repository.read`; APPROVE/REQUEST_CHANGES need `pull_request.approve`                    |
| GET / POST           | `…/{r}/issues`, `…/issues/{n}/comments`           | `repository.read`                                                                         |
| GET / PATCH          | `…/{r}/issues/{n}`                                | `repository.read` (+ Forgejo: author or writer)                                           |
| GET / POST / DELETE  | `/users/me/git-tokens`                            | authenticated; token value returned once                                                  |
| GET / POST / DELETE  | `/users/me/ssh-keys`                              | authenticated                                                                             |

### Git transport

- HTTPS: `git clone http(s)://<host>/git/{owner}/{repo}.git` with username =
  platform username, password = a git token (`sep_git_…`). Only smart-HTTP is
  supported.
- SSH: `ssh://git@<host>:12222/{owner}/{repo}.git` after registering a key.

### Internal

`POST /api/v1/internal/git/webhooks/forgejo/{tenantId}` — Forgejo only;
HMAC-signed, replay-protected (not in the public OpenAPI document).

## Phase 1 endpoints

| Method        | Path                                                              | Access                                                                         |
| ------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| GET           | `/api/v1/users/me`                                                | authenticated — profile + memberships                                          |
| GET           | `/api/v1/roles`                                                   | authenticated — role catalogue                                                 |
| GET           | `/api/v1/tenants`                                                 | authenticated — my workspaces                                                  |
| POST          | `/api/v1/organizations`                                           | authenticated — create team workspace (tenant + organization)                  |
| GET / PATCH   | `/api/v1/tenants/{tenantId}`                                      | `tenant.read` / `tenant.settings.manage`                                       |
| GET           | `/api/v1/tenants/{tenantId}/organizations`                        | `organization.read`                                                            |
| GET / PATCH   | `/api/v1/tenants/{tenantId}/organizations/{organizationId}`       | `organization.read` / `organization.manage`                                    |
| GET / POST    | `/api/v1/tenants/{tenantId}/members`                              | `tenant.members.read` / `tenant.members.manage`                                |
| DELETE        | `/api/v1/tenants/{tenantId}/members/{userId}`                     | `tenant.members.manage` + anti-escalation + last-owner rule                    |
| GET / POST    | `/api/v1/tenants/{tenantId}/organizations/{organizationId}/teams` | `team.read` / `team.create`                                                    |
| GET / DELETE  | `…/teams/{teamId}`                                                | `team.read` / `team.manage`                                                    |
| GET / POST    | `…/teams/{teamId}/members`                                        | `team.read` / `team.members.manage`                                            |
| DELETE        | `…/teams/{teamId}/members/{userId}`                               | `team.members.manage`                                                          |
| GET           | `/api/v1/tenants/{tenantId}/role-assignments`                     | `tenant.members.read`                                                          |
| POST / DELETE | `/api/v1/tenants/{tenantId}/role-assignments[/{id}]`              | member; `role.assign` at the target scope + anti-escalation (service-enforced) |
| GET           | `/api/v1/tenants/{tenantId}/audit-logs`                           | `tenant.audit.read`                                                            |

## Phase 0 endpoints

### Core API

| Method | Path                                    | Auth                  | Description                                                                                                    |
| ------ | --------------------------------------- | --------------------- | -------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/v1/health/live`                   | none                  | Process liveness                                                                                               |
| GET    | `/api/v1/health/ready`                  | none                  | PostgreSQL + Redis readiness (`503` if any is down)                                                            |
| POST   | `/api/v1/system/diagnostics/queue-ping` | `x-diagnostics-token` | Enqueue `system.ping`, wait for the worker, return the persisted check. `404` when `DIAGNOSTICS_ENABLED=false` |

### Query Converter

| Method | Path                   | Description                                                      |
| ------ | ---------------------- | ---------------------------------------------------------------- |
| GET    | `/api/v1/health/live`  | Liveness                                                         |
| GET    | `/api/v1/health/ready` | Engine readiness                                                 |
| GET    | `/api/v1/info`         | Service and engine versions (HMAC-signed requests only, Phase 4) |

### Worker (internal only)

`GET /health/live`, `GET /health/ready` (PostgreSQL, Redis, queue worker running).

## Machine-readable contract and examples

- [`openapi.json`](openapi.json) — exported OpenAPI 3 document (same as
  `GET /api/docs/openapi.json` with `SWAGGER_ENABLED=true`). Request bodies,
  parameters and enums are complete; many responses have no schema yet.
- [`response-examples.json`](response-examples.json) — **real** responses
  captured from the local stack for 100+ operations, including error envelopes
  (arrays trimmed to two items, one-time secrets replaced by
  `sep_<kind>_<shown-once>`). Regenerate with
  `set -a; source .env; set +a; node scripts/capture-api-examples.mjs`.
