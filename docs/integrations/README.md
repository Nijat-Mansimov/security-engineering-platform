# Enterprise integrations

Phase 5 connects the platform to customer SIEM/XDR platforms. Design:
[ADR-0015](../adr/0015-integration-framework-and-deployment-workflow.md)
(framework, credentials, deployment workflow, webhooks) and
[ADR-0016](../adr/0016-connector-agent-and-gateway.md) (connector agent and
mTLS gateway).

```
                         ┌──────────────── platform ────────────────┐
 user ── API ── deployments / approvals ── PostgreSQL (RLS)          │
                    │ DIRECT                    │ CONNECTOR           │
                    ▼                           ▼                     │
              BullMQ "deployment"        connector_jobs ◄── connector-gateway (mTLS, :8443)
                    │                                              ▲  │
              worker ── adapter ── SafeHttpClient ── vendor API    │  │
                    │                                              │  │
              worker finalizer ◄── BullMQ "deployment.finalize" ───┘  │
                    │   verify target state, rule status, audit       │
                    └── BullMQ "webhook" ── signed POST ── customer endpoint
                                                                      │
 customer network:  sep-connector (Go) ── outbound HTTPS + client cert ┘
                         └── local vendor API with local credentials
```

## Providers and capabilities

`GET /api/v1/integrations/providers` returns the registry
(`@sep/integrations`). Each adapter declares its capabilities; the registry
refuses adapters whose methods and capabilities disagree.

| Provider                  | Key            | Rule dialect       | Capabilities                                                                                                 | Execution         |
| ------------------------- | -------------- | ------------------ | ------------------------------------------------------------------------------------------------------------ | ----------------- |
| Splunk Enterprise / Cloud | `splunk`       | `splunk:spl`       | `rule.read`, `rule.create`, `rule.update`, `rule.validate`, `rule.deploy`, `rule.delete`, `rule.status.read` | DIRECT, CONNECTOR |
| Cortex XSIAM              | `cortex-xsiam` | `cortex-xsiam:xql` | same without `rule.validate` (no parse-only endpoint; XQL syntax is checked by the converter)                | DIRECT, CONNECTOR |

How rules are represented on the target:

- **Splunk**: scheduled saved search `SEP-<rule id>` in the configured app and
  owner namespace (`/servicesNS/{owner}/{app}/saved/searches`), cron schedule
  and dispatch window from the integration config, `alert.severity` from the
  rule severity. Validation calls `/services/search/parser` (parses, does not
  run a search). Authentication: Splunk authentication token (Bearer).
- **Cortex XSIAM**: correlation rule `SEP-<rule id>` through
  `/public_api/v1/correlations/{get,insert,delete}`; severity mapped to
  `SEV_010_INFO`…`SEV_050_CRITICAL`; schedule, search window, timezone and alert
  category from the integration config. Authentication: standard or advanced
  API key (`x-xdr-auth-id`, nonce, timestamp, SHA-256 signature).

Both adapters are verified against a **contract stub** (`tests/fixtures/fake-siem`),
not against live Splunk or XSIAM systems (gap register G-INT-1). Microsoft
Sentinel and Elastic are not implemented yet (G-INT-2).

Deployments never convert implicitly: the rule's dialect must be one the
provider accepts. Convert with the Phase 4 converter, review, commit, then
deploy the committed rule.

## Integrations and credentials

| Field           | Meaning                                                                                    |
| --------------- | ------------------------------------------------------------------------------------------ |
| `environment`   | `PRODUCTION`, `STAGING` or `DEVELOPMENT` (drives the approval policy)                      |
| `executionMode` | `DIRECT` (platform calls the vendor API) or `CONNECTOR` (an agent in the customer network) |
| `config`        | Non-secret provider settings, validated strictly against the provider schema               |

Credentials (`PUT …/integrations/{id}/credential`) exist only for `DIRECT`
integrations and are **write-only**: no endpoint returns them, responses show
only `{kind, rotatedAt}`. Storage is envelope encryption: a random data key per
credential (AES-256-GCM, bound to tenant + integration + kind), wrapped by a
key-encryption key from `CREDENTIALS_KEKS` (`id:hex`, first = primary; older
keys keep decrypting during rotation). Plaintext exists only in the worker for
one call. A KMS/HSM key provider plugs in behind `KeyEncryptionKeyProvider`
(not implemented yet, G-SEC-2).

`POST …/integrations/{id}/health-check` queues a connection test (worker for
DIRECT, agent job for CONNECTOR); results appear in `health` and in
`…/events` (append-only).

## SSRF protection

Every platform-originated request to a customer-supplied URL (DIRECT vendor
APIs, webhooks) goes through `SafeHttpClient` (`@sep/integration-sdk`):

- HTTPS only; `OUTBOUND_ALLOW_HTTP=true` only for local development
  (refused at start-up when `NODE_ENV=production`);
- no credentials in URLs, header allow-list, no CR/LF injection;
- DNS resolved by the client; every address checked against blocked ranges
  (loopback, RFC 1918, link-local incl. `169.254.169.254`, CGNAT, multicast,
  reserved, documentation, IPv6 ULA/link-local, NAT64, IPv4-mapped IPv6);
- the connection is pinned to the checked address (no DNS rebinding);
- no redirects; connect timeout, total timeout, 2 MiB response cap;
- `OUTBOUND_ALLOWED_PRIVATE_HOSTS` (exact host names) exists for the local
  stack and tests only and must be empty in production (enforced).

URLs are checked when an integration or webhook is created/updated **and** on
every request.

## Deployment workflow

1. An organization admin configures the **deployment policy**
   (`PUT …/deployment-policy`). Without a policy nothing can be deployed.
   Production always needs ≥ 1 approval and never allows self-approval
   (enforced by the API, CHECK constraints and a trigger).
2. A user with `rule.deploy` on the rule's repository requests a deployment
   (`POST …/deployments`, optional `Idempotency-Key`). The rule must be on the
   default branch, `VALID` (or `WARNING` if the policy allows) and in a dialect
   the target accepts. The request snapshots commit, blob, query, name and
   severity.
3. Approvers (`deployment.approve`, e.g. role `organization.deployment_approver`)
   approve or reject. One decision per person; the requester cannot approve
   their own production deployment; one rejection ends it. The requester can
   cancel while it waits.
4. When approvals are complete the deployment is queued: a BullMQ job (DIRECT)
   or a `connector_jobs` row (CONNECTOR, created in the same transaction).
5. Execution: the rule must be unchanged since the request
   (`deployment.rule_changed` otherwise); Splunk validates through its parser;
   the adapter creates or updates the rule.
6. Verification: the target state is read back (`rule.status.read`) and must
   exist with identical query text (or be absent after a deletion), otherwise
   `deployment.verification_failed`.
7. The rule's `deploymentStatus` is updated, every step is in
   `…/deployments/{id}/logs` (append-only), audit records are written and
   webhooks are sent.

**Rollback** (`POST …/deployments/{id}/rollback`) creates a new deployment that
restores the previous successful version of the same rule on the same target —
or removes the rule if there was none — and goes through the same policy and
approvals. Only the newest successful deployment can be rolled back.

Statuses: `PENDING_APPROVAL → QUEUED → RUNNING → SUCCEEDED | FAILED`;
`REJECTED` and `CANCELLED` are final. Final deployments are immutable (trigger).

## Webhooks

`POST …/webhooks` with an HTTPS URL and event types returns the signing secret
**once** (`whsec_…`; `…/rotate-secret` issues a new one). Events:
`deployment.requested|approved|rejected|succeeded|failed`,
`connector.online|offline`, `conversion.completed`; `…/ping` sends
`webhook.ping`. Payloads contain ids and statuses, never query text or secrets.

Each delivery is a `POST` with:

| Header              | Value                                                       |
| ------------------- | ----------------------------------------------------------- |
| `X-SEP-Event-Id`    | Event id (deduplicate on this — replay protection)          |
| `X-SEP-Event-Type`  | Event type                                                  |
| `X-SEP-Delivery-Id` | Delivery id                                                 |
| `X-SEP-Timestamp`   | Unix seconds                                                |
| `X-SEP-Signature`   | `v1=` + hex HMAC-SHA256(secret, `"<timestamp>.<raw body>"`) |

Receiver check (Node):

```js
const expected = 'v1=' + createHmac('sha256', secret).update(`${ts}.${rawBody}`).digest('hex');
const fresh = Math.abs(Date.now() / 1000 - Number(ts)) <= 300;
if (!fresh || !timingSafeEqual(Buffer.from(expected), Buffer.from(signature))) reject();
if (alreadyProcessed(eventId)) ignore();
```

Retries: 8 attempts with exponential backoff for network errors, 5xx, 408 and
429; other 4xx and blocked destinations fail immediately. After 50 consecutive
failed deliveries the subscription is disabled (`disabledReason =
too_many_failures`); re-enable with `PATCH {status: "ACTIVE"}`.

## Connector agent

The Go agent (`apps/connector-agent`) runs in the customer network, connects
outbound to the connector gateway, and executes only allow-listed job types
(`RULE_VALIDATE`, `RULE_DEPLOY`, `RULE_DELETE`, `RULE_STATUS`,
`INTEGRATION_HEALTH`). It contains no command execution (a test fails the
build if `os/exec`, `syscall.Exec` or similar appear). Vendor credentials stay
in the agent's local configuration. See
[apps/connector-agent/README.md](../../apps/connector-agent/README.md) for
installation.

Enrollment and identity:

1. `POST …/connectors` → `POST …/connectors/{id}/enrollment-tokens` returns a
   single-use token (`sep_cet_…`, default 60 minutes, only its hash is stored).
2. The agent creates a P-256 key locally and enrolls with token + CSR; the
   gateway issues a 7-day client certificate (subject = instance id, SAN
   `urn:sep:connector:<tenant>:<connector>:<instance>`).
3. Every request is authenticated by mTLS (chain to the connector CA) and by
   the certificate fingerprint in `connector_instances`. Revoking an instance
   (`POST …/instances/{id}/revoke`) takes effect on its next request; leased
   jobs return to the queue. Certificates are renewed after half their
   lifetime.

Health: heartbeat every 30 s with version, OS/arch and per-integration health.
The worker's connector monitor marks a connector `OFFLINE` after 90 s without
heartbeat (`connector.offline` webhook) and back `ONLINE` on the next
heartbeat; expired job leases are retried (3 attempts) and then fail the
deployment.

Updates: the gateway serves an operator-provided manifest
(`CONNECTOR_UPDATE_MANIFEST`); the agent installs only builds whose manifest is
signed with the Ed25519 release key configured at install time
(`SEP_UPDATE_PUBLIC_KEY`) and whose SHA-256 matches. No release signing
pipeline exists yet (G-CON-3).

## Permissions

| Permission                 | Granted to (system roles)                                |
| -------------------------- | -------------------------------------------------------- |
| `integration.read`         | tenant owner/admin, organization admin/member, approver  |
| `integration.manage`       | tenant owner/admin, organization admin                   |
| `connector.read`           | tenant owner/admin, organization admin/member, approver  |
| `connector.manage`         | tenant owner/admin, organization admin                   |
| `deployment.read`          | tenant owner/admin, organization admin/member, approver  |
| `deployment.approve`       | tenant owner/admin, organization admin, approver         |
| `deployment_policy.manage` | tenant owner/admin, organization admin                   |
| `webhook.read` / `.manage` | tenant owner/admin, organization admin                   |
| `rule.deploy` (repository) | tenant owner/admin, organization admin, repository admin |
