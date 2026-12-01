# SEP Web

Web frontend of the **Security Engineering Platform** — detection engineering as
code: Git repositories and pull requests for rules, automatic validation and
MITRE ATT&CK coverage, query conversion (Cortex XQL · Splunk SPL · Microsoft
KQL), approval-gated deployments to Splunk and Cortex XSIAM, connector agents,
SSO/SCIM, service accounts, plans and audit.

The backend (separate repository `security-engineering-platform`) is the single
source of truth: every screen maps to a real API endpoint.

## Stack

| Concern | Choice |
| --- | --- |
| UI | React 19, TypeScript 6 (strict), Vite 8 |
| Routing / data | React Router 8 (code-split pages), TanStack Query 5 |
| Styling | Tailwind CSS 4 with semantic design tokens (light + dark), Radix UI primitives, Octicons |
| Auth | OpenID Connect Authorization Code + PKCE (`oidc-client-ts`), tokens in memory only |
| Content | `marked` + DOMPurify (strict allow-list) for untrusted Markdown |
| Tests | Vitest + Testing Library, Playwright (system Chrome), API contract check |

## Quick start (development)

Prerequisites: Node ≥ 22.22, the backend stack running (`make up` in the
platform repository: API on `:13000`, Keycloak on `:18080`).

```bash
npm install
cp .env.example .env.local     # defaults match the local backend
npm run dev                    # http://localhost:5173
```

The dev server proxies `/api` to the backend (the API sends no CORS headers by
design, so the app is always served from the same origin as `/api`). The dev
identity-provider client `sep-web` allows the redirect URI
`http://localhost:5173/*`.

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Dev server with HMR on port 5173 |
| `npm run build` | Typecheck + production build to `dist/` |
| `npm run lint` / `npm run format:check` | ESLint (incl. React Hooks rules, no `dangerouslySetInnerHTML` outside `Markdown`) / Prettier |
| `npm test` | Unit tests (Vitest) |
| `npm run test:e2e` | Playwright against a running stack; needs `E2E_USERNAME`, `E2E_PASSWORD` of a dev-realm user |
| `npm run check:contract` | Compares `src/lib/api` with the backend's real response examples |
| `npm run ci` | Lint, format check, typecheck, unit tests, build |

## Configuration

Runtime configuration (container) — one image for every environment:

| Variable | Default | Purpose |
| --- | --- | --- |
| `SEP_BACKEND_URL` | `http://api:3000` | Where nginx proxies `/api` and `/git` |
| `SEP_OIDC_AUTHORITY` | `http://localhost:18080/realms/sep` | OIDC issuer (also allowed in the CSP) |
| `SEP_OIDC_CLIENT_ID` | `sep-web` | Public OIDC client (PKCE S256) |
| `SEP_OIDC_SCOPE` | `openid profile email` | Requested scopes |
| `SEP_PUBLIC_URL` | origin of the page | Public URL shown in clone/SCIM instructions |

The container renders `/config.js` from these variables at start-up; the app
reads it before falling back to build-time `VITE_*` values (`.env.example`).
All values are public — never put secrets in them.

Identity-provider client requirements: public client, standard flow, PKCE S256,
redirect URIs `https://<host>/auth/callback` and `https://<host>/auth/silent`,
post-logout redirect `https://<host>/signed-out`, web origin `https://<host>`,
and an audience mapper adding the API audience (`sep-api`) to access tokens.

## Production

```bash
docker build -t sep-web:<version> .
docker run -p 8080:8080 \
  -e SEP_BACKEND_URL=http://api:3000 \
  -e SEP_OIDC_AUTHORITY=https://idp.example.com/realms/sep \
  sep-web:<version>
```

The image is `nginxinc/nginx-unprivileged` (non-root, port 8080) serving the
static build with:

- SPA fallback, immutable caching for hashed assets, `no-cache` for HTML;
- reverse proxy for `/api` and `/git` (streaming, large pushes) to the backend;
- security headers: strict Content-Security-Policy (no inline scripts,
  `connect-src`/`frame-src` limited to self and the IdP), `X-Frame-Options:
  DENY`, `nosniff`, referrer and permissions policies;
- `/healthz` for orchestrator health checks;
- OS packages upgraded at build time; image scanned with Trivy in CI.
  `.trivyignore.yaml` lists nginx CVEs that do not apply to this configuration
  (no HTTP/2, HTTP/3, TLS, mail or resolver in the container) with an expiry
  date that forces the move to nginx 1.30.7+.

Terminate TLS in front of it (load balancer or ingress) and route the whole
host to this container; it forwards `/api` and `/git` itself.

## Security model (frontend)

- Access tokens live in memory only; a reload restores the session silently
  (`prompt=none`) from the identity provider's session. Only the transient PKCE
  state uses `sessionStorage` during a login round trip.
- Post-login redirects accept same-origin relative paths only.
- Repository content, issues, wiki pages and release notes are untrusted:
  rendered as text or through the sanitising `Markdown` component.
- One-time secrets (API keys, Git/SCIM/enrollment tokens, webhook secrets) are
  shown once in a dedicated dialog and never stored.
- Permission checks in the UI only hide controls; the API enforces access
  (403/404 are handled in place).
- No analytics, trackers or third-party requests; fonts are self-hosted.

## Project structure

```
src/
  components/layout   app shell, headers, public pages, layouts, error boundary
  components/ui       design-system components (Button, Box, Dialog, Menu, Flash, Markdown…)
  features/<area>     pages per product area (dashboard, workspace, repository, rules,
                      conversions, deployments, integrations, connectors, settings,
                      user, platform, landing)
  lib/api             typed API client and DTOs
  lib/auth            OIDC provider, in-memory token store
  lib/                query client, RBAC hints, workspace context, formatting
  styles/index.css    design tokens and base styles
e2e/                  Playwright tests
docker/               nginx template and runtime-config entrypoint
```

## What the backend does not offer (by design, not shown)

No blame or full-text code search (files can be created, uploaded, edited,
renamed and deleted from the browser; bigger changes go through Git), no CI/Actions, no AI chat, no package registry, no
projects/discussions, no public profiles. See the backend's
`docs/frontend/frontend-build-prompt.md` for the full contract.
