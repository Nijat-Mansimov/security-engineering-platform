# Runbook: local development

## First start

```bash
make env && make up && make smoke
```

## Port already in use

`Bind for 127.0.0.1:<port> failed: port is already allocated` — another process
or container uses the host port. Change the matching `*_PORT` in `.env`
(`POSTGRES_PORT`, `REDIS_PORT`, `API_PORT`, `CONVERTER_PORT`) and re-run
`make up`. If you change `POSTGRES_PORT`, also update the port inside
`DATABASE_URL`/`MIGRATION_DATABASE_URL` at the bottom of `.env`.

## `password authentication failed`

The Postgres volume was initialised with different secrets (e.g. after
`generate-env.sh --force`). Roles are only created on an empty volume:

```bash
make reset && make up      # deletes local data
```

## Migration failed / `migrate` container exited non-zero

```bash
docker compose logs migrate
make migrate-status
```

Fix the migration (only if not yet shared), `make reset`, `make up`.

## Service unhealthy

```bash
make ps
docker compose logs --tail=200 api worker converter
curl -s http://127.0.0.1:13000/api/v1/health/ready
```

Readiness lists which dependency is failing; the reason is in the service logs
(`Readiness probe failed`).

## Diagnostics queue ping returns 504

The worker did not process the job within 10 s. Check `docker compose logs
worker` and that the worker is healthy (`make ps`).

## Inspecting data

```bash
source .env
docker compose exec postgres psql -U "$POSTGRES_SUPERUSER" -d sep
docker compose exec redis redis-cli   # authenticates via REDISCLI_AUTH
```

## Authentication returns 401 for a fresh Keycloak token

- Tokens must be requested via `http://localhost:<KEYCLOAK_PORT>` — the issuer
  is fixed to `KC_HOSTNAME`, and the API accepts only that exact `iss`.
- The token must carry `aud: sep-api` (clients `sep-web` / `sep-integration-tests`
  add it). ID tokens are rejected by design.
- If you changed `KEYCLOAK_PORT`, also update `OIDC_ISSUER` in `.env` and
  recreate the stack (`docker compose up -d --force-recreate api keycloak`).

## Authentication returns 503 IDENTITY_PROVIDER_UNAVAILABLE

The API cannot fetch the JWKS: check `make ps` (keycloak healthy?) and
`docker compose logs api | grep "Identity provider unavailable"`.

## 429 Too many requests during local testing

The per-IP limit is `RATE_LIMIT_MAX_REQUESTS` per minute (2000 in the dev
`.env`, 300 by default). Wait a minute or raise it in `.env` and run
`docker compose up -d api`.

## Git push/clone fails

- `401` — missing/invalid/expired/revoked git token; use the platform username
  and a `sep_git_…` token as password.
- `403 Token lacks the git:write scope` — create a token with `git:write`.
- `403 Permission denied` — the user lacks `repository.write`.
- `404 Repository not found` — the user is not a member and the repository is private.
- `remote: ... protected branch` — branch protection: open a pull request.
- Access just granted but Forgejo still refuses (SSH): the collaborator sync
  runs asynchronously — check `docker compose logs worker | grep synchronised`.

## Forgejo

- Logs: `docker compose logs forgejo`; health: `docker compose ps forgejo`.
- The Forgejo UI is intentionally not published. For debugging only:
  `docker compose exec forgejo forgejo admin user list`.
- Existing environments created before Phase 2 need `make reset` once (the
  Forgejo database is created by the PostgreSQL init scripts).

## Rules are not indexed

- `GET /api/v1/tenants/{t}/repositories/{r}/rules/index-status` shows the last
  run (status, commit, invalid files, duplicates).
- Only the default branch is indexed; check that the push reached it.
- `docker compose logs worker | grep -E "Repository indexed|Detection job failed"`.
- Force a full rebuild: `POST …/rules/reindex` (repository admin).

## Search returns 503

OpenSearch is down or the `sep_app` account is missing:
`docker compose ps opensearch opensearch-init`, `docker compose logs opensearch-init`.

## Conversions stay QUEUED or fail with `converter.unavailable`

- `docker compose ps converter worker` — both must be healthy.
- `docker compose logs --tail=100 worker converter` — `401` from the converter
  means API/worker and converter use different `CONVERTER_SERVICE_SECRET`
  values: run `make env` (adds the variable to an existing `.env`) and
  `docker compose up -d` so all three containers get the same value.
- The worker retries a conversion 4 times before marking it failed.

## A rule shows `query.syntax_unchecked`

The converter was unreachable while the repository was indexed. Fix the
converter, then `POST /api/v1/tenants/{t}/repositories/{r}/rules/reindex`.
`query.unsupported_construct` is not an error: the query is valid but uses
syntax the converter does not support yet (see docs/converter).

## Enabling the AI fallback locally

Set `CONVERTER_AI_PROVIDER=anthropic` and `CONVERTER_AI_API_KEY=<key>` in
`.env`, then `docker compose up -d converter`. Never commit the key. The
fallback is only used in `assisted`/`best_effort` mode for unsupported
constructs.

## Integrations and deployments locally

- `make up` starts the connector gateway (`https://localhost:18443`, trusts only
  the connector CA from `.env`). `make smoke` additionally starts the
  `fake-siem` contract stub (profile `testing`, `http://localhost:18088`) and
  builds the agent image (profile `connector`).
- The stub accepts Splunk token `fake-splunk-token` and XSIAM key id `7` /
  key `fake-xsiam-key`; `GET /_test/state` shows saved searches, correlation
  rules and received webhooks; `POST /_test/reset` clears them. It is never a
  production component.
- `.env` sets `OUTBOUND_ALLOW_HTTP=true` and
  `OUTBOUND_ALLOWED_PRIVATE_HOSTS=fake-siem` so DIRECT integrations and webhooks
  can reach the stub. Both are refused at start-up with `NODE_ENV=production`.
- A deployment returns `422 DEPLOYMENT_POLICY_REQUIRED` until
  `PUT …/deployment-policy` has been called for the organization.
- Deployments stuck in `QUEUED` with `executionMode: CONNECTOR` are waiting for
  an agent: run one cycle with

  ```bash
  docker compose --profile connector run --rm --no-deps \
    -v sep-agent-local:/var/lib/sep-connector \
    -e SEP_ENROLLMENT_TOKEN=<token from …/enrollment-tokens> \
    -e 'SEP_CREDENTIALS_JSON={"integrations":[{"id":"<integration id>","provider":"splunk","secret":"fake-splunk-token","allowInsecureHttp":true}]}' \
    connector-agent run --once
  ```

  The token is single use; later runs reuse the identity in the volume.

- `TLS: certificate signed by unknown authority` from the agent: the gateway
  and the agent must use the same `CONNECTOR_CA_CERT`; after regenerating the
  CA, delete the agent volume and enroll again.
- The CA in `.env` is generated by `make env` (ECDSA P-256, 10 years). In
  production the CA key belongs in an HSM/KMS (gap register G-SEC-2).

## Plans, quotas and enterprise identity locally

- Make yourself a platform operator: `scripts/platform-operator.sh grant <username>`
  (after your first API call created the user). Then e.g. activate Enterprise
  for a workspace: `POST /api/v1/platform/tenants/{id}/subscription
{"planKey":"enterprise"}`.
- `402 QUOTA_EXCEEDED` / `403 FEATURE_NOT_AVAILABLE`: check `GET
/tenants/{id}/usage`; raise a limit with an operator override (`PUT
/platform/tenants/{id}/entitlement-overrides/{key}`).
- Storage is measured hourly by the worker; API request counters are flushed
  to `usage_records` every 5 minutes (Redis holds the live count).
- Billing events for the local `signed-webhook` provider must be signed with
  `BILLING_WEBHOOK_SECRET` from `.env` (format in docs/commercial).
- SSO/SCIM need the `idp` claim mapper of the dev realm, which is imported
  only into a fresh Keycloak: after pulling Phase 6, run `make reset && make up`
  once (deletes local data).
- Dedicated Forgejo tests use the `forgejo-dedicated` service (profile
  `testing`, started by `make smoke`).

## Access from other machines on the local network

Goal: colleagues open `http://<lan-ip>:5173` while you keep using `http://localhost:5173`.
Only the web dev server (port 5173) is exposed; Keycloak and the API stay on
`127.0.0.1` and are reached through the dev server's proxy (`/api`,
`/realms/sep`, `/resources`). The Keycloak admin console and the master realm are
**not** proxied.

1. Backend `.env`: `KEYCLOAK_PUBLIC_URL=http://<lan-ip>:5173` and
   `OIDC_ISSUER=http://<lan-ip>:5173/realms/sep`; recreate the containers:
   `docker compose up -d keycloak api`. Keycloak then issues every token with this
   issuer — also for users on localhost and for scripts that call
   `localhost:18080` directly — and the admin console stays at
   `http://localhost:18080/admin`.
2. `sep-web/.env.local`: `SEP_DEV_HOST=0.0.0.0` and
   `VITE_OIDC_AUTHORITY=http://<lan-ip>:5173/realms/sep`; restart `npm run dev`.
3. Keycloak client `sep-web` (admin console → Clients): add
   `http://<lan-ip>:5173/*` to _Valid redirect URIs_ and _Valid post logout
   redirect URIs_, `http://<lan-ip>:5173` to _Web origins_, and set _Root URL_ to
   `http://<lan-ip>:5173` (the sign-in page's "Back to SEP" link).
4. **Changing the issuer changes how the API recognises users** (external
   identities are keyed by issuer + subject). Move existing identities, or every
   user signs in to a new, empty account:
   `UPDATE external_identities SET issuer = '<new issuer>' WHERE issuer = '<old issuer>';`
   (as the database owner). Revert the same way when switching back.
5. A plain-HTTP LAN address is not a browser "secure context"; the web app
   shims SHA-256 and `crypto.randomUUID` there (`src/lib/insecure-context.ts`) so
   OIDC/PKCE sign-in works. Tokens travel unencrypted on that network: use it on
   trusted internal networks only, and HTTPS for anything else.

If the machine's IP changes, repeat steps 1–4 with the new address. Clone URLs
in the UI keep pointing at the API host (`localhost:13000`), which other machines
cannot reach.
