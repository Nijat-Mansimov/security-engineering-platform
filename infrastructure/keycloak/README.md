# Keycloak (local development identity provider)

Stand-in OIDC provider for local development and integration tests (ADR-0010).
The API never depends on Keycloak specifically: it validates standard OIDC
access tokens (issuer, audience, JWKS). Production uses a managed OIDC provider
configured through `OIDC_ISSUER`, `OIDC_AUDIENCE` and optionally `OIDC_JWKS_URI`.

- Realm `sep` is imported from `realm-sep-dev.json` on first start. It contains
  **no users and no secrets**.
- Admin console: <http://localhost:18080/admin> — user `admin`, password
  `KEYCLOAK_ADMIN_PASSWORD` from `.env`.
- Clients:
  - `sep-web` — public client, authorization code + PKCE (S256), for the future frontend.
  - `sep-integration-tests` — password grant, **dev realm only**, used by `tests/`.
- Both clients add the `sep-api` audience to access tokens.
- MFA (TOTP) can be enabled per user or as a required action; the platform will
  enforce MFA policies via token claims in a later phase.
- Social login (GitHub, Google, Microsoft/Outlook): see below.

## Login theme (`themes/sep`)

The realm uses the `sep` login theme (mounted into the container by Docker
Compose): sign-in, registration, password and OTP pages render in the
platform's own design while credentials stay with the identity provider
(no password collection in the web app — OAuth 2.1 / PKCE). It extends the
unstyled `base` theme with `template.ftl` and `resources/css/sep.css`.

- Only GitHub/Google/Microsoft buttons are rendered; tenant SAML brokers (`sso-<tenant>`) never appear on the shared page.
- The web app opens registration directly with `prompt=create`.
- Production: copy `themes/sep` into the IdP's themes directory (or build it
  into the image) and set the realm's login theme to `sep`.

## Social sign-in (GitHub, Google, Microsoft)

"Continue with …" (sign-in page) and "Sign up with …" (registration page)
appear only for providers that are configured and enabled. Credentials live in
`.env` (git-ignored), never in `realm-sep-dev.json`.

Step-by-step guide for obtaining the client IDs/secrets: [`docs/runbooks/social-login-setup.md`](../../docs/runbooks/social-login-setup.md).

1. Create an OAuth app at each provider with redirect URI
   `http://localhost:18080/realms/sep/broker/<alias>/endpoint`:
   - **GitHub** (`github`): Settings → Developer settings → OAuth Apps → New OAuth App.
   - **Google** (`google`): Google Cloud Console → APIs & Services → Credentials →
     OAuth client ID (type *Web application*); configure the consent screen first.
   - **Microsoft** (`microsoft`): Microsoft Entra admin center → App registrations →
     New registration, *Accounts in any organizational directory and personal
     Microsoft accounts* (needed for Outlook.com/Hotmail); add a client secret
     under *Certificates & secrets*.
2. Set `GITHUB_OAUTH_CLIENT_ID/_SECRET`, `GOOGLE_OAUTH_CLIENT_ID/_SECRET`,
   `MICROSOFT_OAUTH_CLIENT_ID/_SECRET` (and optionally `MICROSOFT_OAUTH_TENANT`,
   default `common`) in `.env`.
3. Run `make social-login`. It is idempotent: providers with both values are
   created/updated and enabled; ones without values are disabled.

Account linking: GitHub and Google e-mails are trusted (verified by the
provider), so a matching existing account is linked. Microsoft e-mails are not
trusted (multi-tenant e-mail claims may be unverified), so Keycloak asks the
user to confirm the existing account before linking. The platform derives the
handle from `preferred_username` (GitHub login, or the part of the e-mail
before `@`).

Production: register the production redirect URI
(`https://<idp-host>/realms/<realm>/broker/<alias>/endpoint`) and configure
the same providers in the production IdP.
