# ADR-0010: Identity — OIDC resource server with a provider-independent adapter

- Status: Accepted
- Date: 2026-11-21

## Context

Authentication must use a managed OIDC provider, be replaceable, and support
email/password, social login, MFA, and later SAML SSO and SCIM for enterprises.
The API must stay stateless and horizontally scalable.

## Decision

- The Core API is an **OAuth 2.0 resource server**. Clients (the future
  frontend) sign in at the IdP with authorization code + PKCE and call the API
  with a bearer **access token**. The API never handles passwords.
- `IdentityProviderAdapter` (`verifyAccessToken`) is the only dependency on the
  IdP. The generic `OidcJwtIdentityProviderAdapter` verifies JWT access tokens
  with `jose` against the provider's JWKS:
  - exact `iss`, required `aud` (`OIDC_AUDIENCE`, e.g. `sep-api`) — so ID tokens
    and tokens minted for other clients are rejected,
  - algorithm allow-list (asymmetric only: RS/PS/ES/EdDSA; `none`/HS* rejected),
  - `exp`/`iat` with bounded clock tolerance, max token size,
  - keys cached, refreshed on unknown `kid` (rotation), 5 s fetch timeout.
    Unreachable IdP → `503 IDENTITY_PROVIDER_UNAVAILABLE`; bad token → `401`.
- **JIT provisioning**: users are keyed by `(issuer, subject)` in
  `external_identities`. E-mail is stored but **never used to link accounts**
  (prevents takeover via an unverified e-mail at another IdP). First login
  creates the user and a personal workspace (INDIVIDUAL tenant) owned by them,
  atomically with audit records.
- **Deactivation** is enforced on every request (`users.status`), independent of
  token lifetime.
- **Local development/tests**: Keycloak 26 runs in Docker Compose with a
  committed realm (no users, no secrets). Production uses any managed OIDC
  provider (Auth0, Zitadel Cloud, Entra ID, managed Keycloak) via
  `OIDC_ISSUER`/`OIDC_AUDIENCE`/`OIDC_JWKS_URI` only. The password grant is
  enabled solely for the dev-realm test client.

## Consequences

- Social login, MFA policies and enterprise federation (SAML) are configured at
  the IdP, not in platform code. Per-tenant MFA _enforcement_ (checking
  `amr`/`acr` claims) and SCIM provisioning are Phase 6 work and will extend the
  adapter interface.
- Session management (listing/revoking sessions) is delegated to the IdP; access
  tokens are short-lived (5 min in the dev realm). A platform-side session
  registry can be added if product requirements demand it.
- No cookies are used by the API, so CSRF does not apply to it; a future BFF that
  uses cookies must add CSRF protection.
