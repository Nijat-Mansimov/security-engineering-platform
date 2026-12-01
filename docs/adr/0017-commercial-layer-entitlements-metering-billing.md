# ADR-0017: Commercial layer — plans, entitlements, metering, quotas, billing, licensing

- Status: Accepted
- Date: 2026-11-21
- Builds on: ADR-0004 (RLS), ADR-0005 (BullMQ), ADR-0011 (RBAC)

## Context

Master prompt §11 / Phase 6: entitlement-based licensing with plans that are
not hard-coded in business logic, feature checks through
`entitlementService.hasFeature(tenantId, featureKey)`, initial plans
Community / Team / Enterprise, subscriptions separate from tenants, limits for
seats, private repositories, monthly conversions, API requests, storage,
integrations, connectors, audit retention, enterprise SSO, dedicated Forgejo
and advanced deployment features, usage metering, subscription lifecycle and
a separate payment-provider module.

## Decision

### Catalogue vs. composition

- The **feature catalogue** (keys, kind `boolean` | `limit`, unit) is code
  (`@sep/shared-types` `EntitlementKey`), because code must know what it
  checks. **Which plan grants what** is data: `plans` + `plan_entitlements`
  seeded by migration and changeable by platform operators without a deploy.
  Business logic never compares plan keys.
- Limits use `-1` for unlimited.

### Subscriptions

- `subscriptions` (tenant-owned, RLS): plan, status (`TRIALING`, `ACTIVE`,
  `PAST_DUE`, `CANCELED`, `EXPIRED`), current period, trial end,
  `cancel_at_period_end`, payment provider + external reference. At most one
  non-terminal subscription per tenant (partial unique index); history is kept.
- Every tenant always has a subscription: personal workspaces start on
  Community, team workspaces on a 14-day Team trial. Existing tenants are
  backfilled by the migration.
- Effective entitlements = plan entitlements of the current subscription
  (`TRIALING`, `ACTIVE`, or `PAST_DUE` within a 7-day grace period), otherwise
  the plan marked `is_fallback` (Community) — a lapsed tenant is downgraded,
  never locked out of its data — plus **entitlement overrides**.
- **Enterprise licensing** = entitlement overrides per tenant (contract
  reference, optional expiry) managed by platform operators.

### Metering and quotas

- `usage_records` (tenant-owned): `(tenant, metric, period_start)` with a
  quantity; counters (conversions, API requests) and gauges (storage, seats).
- Hard quotas are checked in the transaction that consumes them
  (`EntitlementService.assertWithinLimit`), with an atomic counter upsert for
  monthly counters: seats on member add / SCIM provisioning, private
  repositories on create/visibility change/transfer-in, conversions on
  conversion create, integrations, connectors, service accounts on create.
  Exceeding a limit → `402 QUOTA_EXCEEDED`; missing feature → `403
FEATURE_NOT_AVAILABLE` (both with the entitlement key in `details`).
- API requests: every authorized tenant-route request increments a Redis
  counter per tenant and month; the request is refused with `429
QUOTA_EXCEEDED` when the monthly quota is used up. The worker flushes the
  counters to `usage_records` (Redis outage → fail open, like rate limiting).
- Storage: the worker measures repository sizes from Git hosting hourly; new
  repositories and pushes are refused while a tenant is over its storage quota.
- Audit retention: a daily worker job deletes audit records older than the
  tenant's retention through a SECURITY DEFINER function that refuses to delete
  anything younger than 30 days.

### Billing

- `BillingProvider` interface (create checkout, cancel, resume, verify and
  parse webhooks) in `@sep/billing`. Implemented providers: `manual`
  (invoice/contract: plan changes are requested by the tenant and activated by
  a platform operator) and `signed-webhook` (generic HMAC-signed event format
  `sep.billing/v1` for a billing bridge). No card processor adapter is
  implemented (gap register G-BIL-1).
- Inbound billing webhooks: HMAC-SHA256 over timestamp + body, ±300 s, event id
  stored in `billing_events` (unique) for replay protection.
- Lifecycle job (worker, hourly): trial end, grace expiry of `PAST_DUE`,
  cancellation at period end, period roll-over for manual subscriptions.

### Platform operators

- `platform_operators` (global table; the runtime role can only read it;
  grants through `scripts/platform-operator.sh` with the migration role).
- `/api/v1/platform/**` routes require the new `platform-operator` access
  kind: plans and entitlements, tenant subscriptions, overrides, dedicated Git
  instances. Operator actions are audited in the affected tenant's log.

## Consequences

- New limits are a catalogue entry + plan data + one enforcement call.
- Quota checks add one query to the guarded operations; monthly API counting
  adds one Redis `INCR` per tenant request.
- Card payments, invoices, taxes and dunning e-mails are out of scope until a
  provider is chosen.
