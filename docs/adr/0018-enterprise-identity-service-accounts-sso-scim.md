# ADR-0018: Enterprise identity — service accounts and API keys, SAML SSO, SCIM, MFA and session policy

- Status: Accepted
- Date: 2026-11-21
- Builds on: ADR-0010 (OIDC resource server), ADR-0011 (RBAC), ADR-0017

## Context

Phase 6 adds enterprise SSO and SCIM (master prompt §5, §11), API keys with
rotation and service accounts (§13, moved from Phase 5), MFA enforcement and
session management (§5, §14). Every existing module authorizes a `userId`,
sets the RLS context from it and audits `actor_user_id`.

## Decision

### Service accounts and API keys

- A service account **is a user row** with `kind = SERVICE_ACCOUNT`, bound to
  exactly one tenant (`service_accounts` row, tenant membership, normal role
  assignments). All existing authorization, RLS and audit code works
  unchanged; audit shows the service account as actor.
- Restrictions (enforced in the guards and services): no IdP identity, no
  personal workspace, never `tenant.owner`, no seats consumed, only
  tenant-scoped routes of its own tenant (routes with access kind
  `authenticated` and the Git gateway are refused).
- API keys: `sep_key_…` (256-bit), SHA-256 stored, display prefix, optional
  expiry, `last_used_at` (throttled), revocation. Rotation issues a new key and
  limits the old one to a grace period (≤ 7 days). Lookup before the tenant is
  known uses a SELECT-only RLS policy keyed by `app.api_key_hash` (the
  connector pattern from ADR-0016). Requires the `api.service_accounts`
  entitlement.

### Enterprise SSO (SAML)

- The platform stays an OIDC resource server; SAML is **brokered by the IdP**.
  `IdentityProviderAdminAdapter` (Keycloak implementation, admin REST API)
  creates one SAML identity provider per SSO connection (alias
  `sso-<tenant id prefix>`), from entity id, SSO URL and signing certificate,
  with signature validation required.
- `tenant_sso_connections` (tenant-owned): protocol, alias, IdP settings,
  allowed e-mail domains, `enforced`, `owner_bypass`. Requires the
  `sso.enterprise` entitlement and `tenant.sso.manage`.
- Access tokens carry the broker alias in the `idp` claim (session-note mapper
  in the realm). When a tenant enforces SSO, human requests to its routes need
  `idp` = its alias; otherwise `403 SSO_REQUIRED`. Owners can bypass when
  `owner_bypass` is on (break-glass, audited by the normal request audit).

### SCIM 2.0

- `/scim/v2` (Users, Groups, ServiceProviderConfig, ResourceTypes, Schemas)
  authenticated with per-tenant SCIM tokens (`sep_scim_…`, hashed,
  SELECT-only lookup policy). Requires the `identity.scim` entitlement and an
  SSO connection.
- Provisioning creates the IdP user with a federated-identity link to the
  tenant's SSO alias (so the later SAML login lands on the same account), the
  platform user and its `(issuer, subject)` identity, tenant membership and
  `organization.member`; seats are enforced. `active=false` suspends the
  membership and revokes the user's sessions; DELETE removes the membership.
  Groups map to teams of the tenant's default organization.

### MFA and sessions

- `tenant_security_policies`: `require_mfa`, accepted `acr` values. Human
  requests to an MFA tenant need `amr` ∋ {`otp`, `mfa`, `hwk`, `swk`} or an
  accepted `acr`; otherwise `403 MFA_REQUIRED`. Requires `security.mfa_enforcement`.
- Session revocation: `users.sessions_revoked_before`; tokens issued before it
  are rejected. `POST /users/me/sessions/revoke` (also logs out IdP sessions
  through the admin adapter), SCIM deactivation and operators use it.
  `GET /users/me/sessions` lists IdP sessions.

## Consequences

- No second principal model to maintain; the price is that service accounts
  occupy the global username namespace (`svc-…`, reserved for humans).
- The SAML browser flow is the IdP's responsibility; the platform tests the
  IdP configuration and the token-based enforcement, not a full SAML login
  (gap register).
