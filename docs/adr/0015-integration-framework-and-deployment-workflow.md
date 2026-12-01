# ADR-0015: Integration framework, credentials, deployment and approval workflow, webhooks

- Status: Accepted
- Date: 2026-11-21
- Builds on: ADR-0004 (RLS), ADR-0005 (BullMQ), ADR-0011 (RBAC), ADR-0013 (rules), ADR-0014 (converter)

## Context

Phase 5 connects the platform to customer SIEM/XDR platforms (master prompt
§9, §10). Requirements that shape the design:

- The framework must not depend on a specific vendor. Adapters declare
  capabilities (`rule.read`, `rule.create`, `rule.update`, `rule.validate`,
  `rule.deploy`, `rule.delete`, `rule.status.read`).
- Two execution models: the platform calls the vendor API directly
  (credentials held by the platform), or a connector agent inside the
  customer network does it (credentials stay with the customer, ADR-0016).
- "Production deployment must not happen without human approval and a tenant
  policy." Deployment and conversion are asynchronous jobs.
- Outbound calls to customer-supplied URLs (vendor APIs, webhooks) are an SSRF
  risk.
- Secrets are never logged and never returned by the API.

## Decision

### Adapter model

- `@sep/integration-sdk` (package) defines `IntegrationAdapter`,
  `Capability`, `IntegrationProviderDescriptor` (provider key, name,
  capabilities, supported rule dialects, config schema, credential kinds) and
  the `ProviderRegistry`. Adapters live in `integrations/<vendor>`
  (`@sep/integration-splunk`, `@sep/integration-cortex-xsiam`).
- An adapter only receives what one call needs: non-secret configuration, a
  credential resolved for this call, and an outbound HTTP client. Adapters
  never read the database or the environment.
- A deployment requires the capability for its action (`rule.deploy`;
  `rule.delete` for undeploy; rollback needs `rule.deploy` or `rule.delete`).
  Rule dialect must be one the provider accepts (`splunk:spl`,
  `cortex-xsiam:xql`); cross-dialect deployment is not done implicitly — the
  user converts (Phase 4), reviews, commits, and deploys the committed rule.
- Splunk: saved searches through the REST API (`/servicesNS/{owner}/{app}/saved/searches`),
  validation through `/services/search/parser` (parses, never runs a search).
  Cortex XSIAM: correlation rules through `/public_api/v1/correlations/{get,insert,delete}`
  with standard or advanced API keys; validation is local (converter syntax
  check) because XSIAM offers no parse-only endpoint and running a query is
  not validation. Both are verified against contract stubs only (gap
  register G-INT-1).

### Integrations and credentials

- `integrations` (organization-scoped): provider, environment
  (`PRODUCTION`/`STAGING`/`DEVELOPMENT`), execution mode (`DIRECT` or
  `CONNECTOR` + connector id), non-secret config validated against the
  provider schema.
- `integration_credentials`: only for `DIRECT` integrations; write-only through
  the API. **Envelope encryption**: each credential has its own random data
  key (AES-256-GCM, associated data = tenant + integration id + kind); the data
  key is wrapped by a key-encryption key through a `KeyEncryptionKeyProvider`.
  The local provider reads `CREDENTIALS_KEK` (key-id prefixed, rotation by
  adding keys); a KMS provider plugs in behind the same interface (gap
  register G-SEC-2). Plaintext exists only in the worker for the duration of
  one job.
- `integration_events`: append-only log (credential set/rotated, connection
  tests, health changes).

### SSRF protection

All outbound HTTP to customer-supplied destinations goes through
`SafeHttpClient`: HTTPS only (plain HTTP only when explicitly enabled for local
development), DNS resolved by the client and every resolved address checked
against blocked ranges (loopback, RFC 1918, link-local incl. cloud metadata,
CGNAT, multicast, IPv6 ULA/link-local, IPv4-mapped forms), the connection
pinned to the checked address (no DNS-rebinding window), no redirects, connect
and total timeouts, response size cap, header allowlist. Private hosts can be
allowed only by an explicit host allowlist (local development / tests).

### Deployment workflow

```
request ─► policy check ─► PENDING_APPROVAL ─(approvals ≥ required)─► QUEUED
   ─► RUNNING ─► SUCCEEDED | FAILED          (REJECTED, CANCELLED are final)
```

- `deployment_policies`: one per organization. **No policy → no deployment**
  (fail closed). Production requires ≥ 1 approval (CHECK constraint) and never
  allows self-approval (CHECK); non-production can require 0..5 approvals.
  Rules must be `VALID` (or `WARNING` if the policy allows) on the default
  branch.
- A deployment snapshots what is deployed: rule id/uid, commit SHA, blob SHA,
  query text, dialect, name, severity, integration, environment, and the
  approvals required at request time. Later pushes never change a pending
  deployment; a deployment whose rule changed before execution fails with
  `deployment.rule_changed` unless it is re-requested.
- Requests need `rule.deploy` on the rule's repository; approvals need
  `deployment.approve` on the organization; the requester cannot approve their
  own production deployment; one decision per approver; a single rejection
  ends the deployment. Every transition is audited and written to
  `deployment_logs` (append-only).
- Execution: `DIRECT` → BullMQ queue `deployment` (worker runs the adapter);
  `CONNECTOR` → a `connector_jobs` row the agent leases. Both end in the same
  worker finalizer that verifies the target state with `rule.status.read`
  (when declared), updates `rules.deployment_status`, writes audit and emits
  webhooks.
- **Rollback** creates a new deployment (`action = ROLLBACK`) that re-deploys
  the snapshot of the previous successful deployment of the same rule to the
  same integration, or deletes the rule when there was none — only if the
  provider declares the needed capability. It goes through the same policy and
  approvals.
- Idempotency keys on `POST /deployments`, as for conversions.

### Webhooks

- `webhook_subscriptions` (organization-scoped): HTTPS URL (SSRF-checked at
  creation and at every delivery), event types, signing secret (envelope
  encrypted; shown once on creation and on rotation).
- Deliveries are BullMQ jobs with exponential backoff (8 attempts) recorded in
  `webhook_deliveries`. Each request carries `X-SEP-Event-Id`,
  `X-SEP-Event-Type`, `X-SEP-Timestamp` and
  `X-SEP-Signature: v1=<hex HMAC-SHA256(secret, "{timestamp}.{body}")>`;
  receivers reject old timestamps and repeated event ids (replay protection).
  A subscription is disabled after 50 consecutive failed deliveries.
- Events: `deployment.requested`, `deployment.approved`, `deployment.rejected`,
  `deployment.succeeded`, `deployment.failed`, `connector.online`,
  `connector.offline`, `conversion.completed`, `webhook.ping`. Payloads carry
  ids and status, never query text or secrets.

## Consequences

- Adding a vendor = one adapter package + registry entry + agent adapter (if
  the vendor should be reachable through connectors).
- The platform holds vendor credentials only for `DIRECT` integrations;
  customers who do not accept that use connectors.
- Platform API keys and service accounts (G-API-1/2) are not part of this
  phase: they need a non-user principal across authorization, RLS context and
  audit, and are planned with the Phase 6 API platform work.
- Microsoft Sentinel and Elastic adapters (named in §9) are not implemented in
  Phase 5 (gap register G-INT-2).
