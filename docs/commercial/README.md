# Commercial layer and enterprise identity

Phase 6. Design: [ADR-0017](../adr/0017-commercial-layer-entitlements-metering-billing.md)
(plans, entitlements, metering, quotas, billing, licensing),
[ADR-0018](../adr/0018-enterprise-identity-service-accounts-sso-scim.md)
(service accounts, API keys, SSO, SCIM, MFA, sessions),
[ADR-0019](../adr/0019-dedicated-git-instances.md) (dedicated Forgejo).

## Plans and entitlements

Code knows only the **catalogue** (`@sep/shared-types` `EntitlementKey`);
which plan grants what is data (`plans`, `plan_entitlements`, editable by
platform operators). Checks go through `EntitlementService`
(`hasFeature(tenantId, key)`, `assertWithinLimitInTx`, `consumeMonthlyInTx`).
`-1` means unlimited, `0` means not included.

| Key                        | Community | Team (14-day trial) | Enterprise | Enforced at                                               |
| -------------------------- | --------: | ------------------: | ---------: | --------------------------------------------------------- |
| `seats.max`                |         5 |                  50 |          ∞ | member add, SCIM provisioning/reactivation                |
| `repositories.private.max` |        10 |                 200 |          ∞ | repository create/fork, visibility → private, transfer in |
| `conversions.monthly`      |       200 |              10 000 |          ∞ | conversion create (atomic counter; replays not counted)   |
| `api.requests.monthly`     |   100 000 |           2 000 000 |          ∞ | every authorized tenant request (`429 QUOTA_EXCEEDED`)    |
| `storage.bytes`            |     1 GiB |              50 GiB |          ∞ | repository create, `git push` (measured hourly)           |
| `integrations.max`         |         2 |                  20 |          ∞ | integration create                                        |
| `connectors.max`           |         1 |                  10 |          ∞ | connector create                                          |
| `audit.retention_days`     |        30 |                 365 |       2555 | daily retention job (never below 30 days)                 |
| `sso.enterprise`           |         — |                   — |          ✓ | SSO connection                                            |
| `identity.scim`            |         — |                   — |          ✓ | SCIM tokens and SCIM API                                  |
| `security.mfa_enforcement` |         — |                   ✓ |          ✓ | requiring MFA                                             |
| `git.dedicated_instance`   |         — |                   — |          ✓ | assigning a dedicated Forgejo                             |
| `deployments.advanced`     |         — |                   ✓ |          ✓ | rollback, policies with more than one approval            |
| `api.service_accounts`     |         0 |                  20 |          ∞ | service account create; API keys stop working without it  |

Errors: limit reached → `402 QUOTA_EXCEEDED`; feature not in plan → `403
FEATURE_NOT_AVAILABLE`; both carry the key in `error.details[0].field`.

## Subscriptions

- Every tenant has exactly one current subscription (`TRIALING`, `ACTIVE`,
  `PAST_DUE`); history is kept. Personal workspaces start on Community, team
  workspaces on a Team trial (`DEFAULT_PLAN_INDIVIDUAL`, `DEFAULT_PLAN_TEAM`).
- A lapsed subscription (trial over, `PAST_DUE` longer than 7 days, canceled)
  falls back to the plan marked `is_fallback` — data stays accessible, limits
  shrink. The worker's lifecycle job (every 15 minutes) applies these
  transitions and renews contract (manual) subscriptions per period.
- Tenant endpoints: `GET /tenants/{t}/subscription`, `GET /tenants/{t}/usage`
  (`subscription.read`); `POST …/subscription/plan-change`, `…/cancel`,
  `…/resume` (`tenant.billing.manage`); `GET /plans`.

## Billing providers

`BILLING_PROVIDER`:

- `manual` — contract/invoice: a plan change becomes `requestedPlan`; a
  platform operator activates it (`POST /platform/tenants/{t}/subscription`).
- `signed-webhook` (local stack default) — a billing bridge receives the
  checkout URL (`BILLING_CHECKOUT_URL_TEMPLATE`, `{reference}`, `{plan}`) and
  reports events to `POST /api/v1/billing/webhooks/signed-webhook`:

```json
{
  "schema": "sep.billing/v1",
  "id": "evt_123",
  "type": "subscription.activated",
  "subscriptionRef": "sub_<subscription id>",
  "planKey": "team",
  "periodEnd": "2026-12-22T00:00:00Z",
  "occurredAt": "2026-11-22T00:00:00Z"
}
```

Headers `X-SEP-Billing-Timestamp` and
`X-SEP-Billing-Signature: v1=<hex HMAC-SHA256(BILLING_WEBHOOK_SECRET, "ts.body")>`
(±300 s). Event ids are stored (`billing_events`): replays answer
`duplicate`. Types: `subscription.activated|renewed|payment_failed|canceled`.
No card-processor adapter is implemented (gap register G-BIL-1).

## Platform operators

Granted with database access only: `scripts/platform-operator.sh grant
<username>` (`revoke`, `list`). Operator API (`/api/v1/platform/**`): plans and
plan entitlements, tenant lookup by slug, tenant subscription, enterprise
licence overrides (`PUT/DELETE …/entitlement-overrides/{key}` with reason,
contract reference, expiry), dedicated Git instances. Actions are audited in
the tenant's log.

## Service accounts and API keys

`/tenants/{t}/service-accounts` (`service_account.manage`). A service account
is a `SERVICE_ACCOUNT` user in exactly one workspace; grant roles with
`/tenants/{t}/role-assignments` (`principalType: "user"`), never
`tenant.owner`. API keys (`sep_key_…`, shown once) authenticate with
`Authorization: Bearer`; rotation keeps the old key for a grace period
(≤ 168 h); revocation and disabling are immediate. Service accounts can call
tenant routes of their workspace only (no `/users/me`, no Git gateway) and
are not seats.

## Enterprise SSO, SCIM, MFA, sessions

- `PUT /tenants/{t}/sso-connection` (`tenant.sso.manage`, `sso.enterprise`):
  SAML settings of the customer IdP; the platform creates a brokered SAML IdP
  in Keycloak and returns the SP endpoints (ACS, entity id, metadata) for the
  customer. `enforced` requires members to arrive through that IdP (`idp`
  claim); `ownerBypass` keeps owners in (break-glass). Enforcing without
  bypass requires the caller to be signed in through the IdP.
- SCIM 2.0 at `/api/v1/scim/v2` with tokens from `POST
/tenants/{t}/scim-tokens` (`tenant.scim.manage`, `identity.scim`, SSO
  connection required): Users (create, get, list with `userName eq`, PUT,
  PATCH, DELETE) and Groups (→ teams of the default organization). Users are
  created in Keycloak with a federated link to the tenant's SAML alias, so the
  first SAML login lands on the provisioned account.
- `PUT /tenants/{t}/security-policy` (`tenant.security.manage`):
  `requireMfa` (and accepted `acr` values). Requests need `amr` ∋
  otp/mfa/hwk/swk/totp or an accepted `acr`. The caller must satisfy MFA
  when enabling it.
- `GET /users/me/sessions` (IdP sessions), `POST /users/me/sessions/revoke`
  (rejects tokens issued before now, IdP logout). SCIM deactivation does the
  same for the user.

IdP administration: `IDP_ADMIN_URL` + client credentials
(`IDP_ADMIN_CLIENT_ID/SECRET`, production) or admin user/password (local
only). Without `IDP_ADMIN_URL` these features answer `503`.

## Dedicated Forgejo

Operators register an existing Forgejo (`POST /platform/git-instances`; URL,
service-account credentials — verified, envelope-encrypted, never returned)
and assign it to an entitled tenant that has no Git data yet (`PUT
/platform/tenants/{t}/git-instance`). Repositories, gateway traffic, webhooks,
access sync and rule indexing of that tenant then use the dedicated instance.
Deploying the Forgejo itself is infrastructure work outside the platform (the Terraform reference runs the shared instance only; G-GIT-5).
