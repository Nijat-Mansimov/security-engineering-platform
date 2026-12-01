# Production readiness and deployment

Two supported shapes (ADR-0021):

- **AWS reference** — `infrastructure/terraform/aws` (ECS Fargate, RDS, ElastiCache,
  OpenSearch, EFS, S3, KMS, Secrets Manager, ALB + NLB). Validated, **never
  applied** in this repository: review and adapt before use.
- **Single host** — `docker-compose.yml` + `docker-compose.tls.yml` +
  `docker-compose.prod.yml` (no HA; suitable for small installations).

## Checklist (all must be true before go-live)

### Identity

- [ ] Production IdP chosen (Keycloak/Entra ID/Okta/…), HTTPS issuer, `OIDC_ISSUER`, `OIDC_AUDIENCE` set.
- [ ] IdP admin access by **client credentials** (`IDP_ADMIN_CLIENT_ID/SECRET`); passwords are refused in production.
- [ ] MFA flow configured in the IdP if tenants will require MFA (G-ID-3).

### Transport security

- [ ] Public TLS at the ALB (ACM certificate, TLS 1.2+ policy) or `TLS_CERT_FILE`/`TLS_KEY_FILE` in the API.
- [ ] `DATABASE_URL` with `sslmode=require&sslaccept=strict&sslcert=<CA bundle>` — the services refuse plaintext in production.
      **RDS:** add the RDS CA bundle (`global-bundle.pem`) to the images at `/etc/ssl/rds/` (build step not in the default Dockerfile).
- [ ] `REDIS_TLS=true` (+ `REDIS_TLS_CA_FILE` for a private CA).
- [ ] OpenSearch over HTTPS (managed domain) — the dev cluster is HTTP on the internal network only.
- [ ] Connector gateway behind a **TCP passthrough** load balancer (mTLS ends in the gateway).
- [ ] `ALLOW_INSECURE_INTERNAL_TRANSPORT` is **not** set (only for single-host installs on an isolated network, documented exception).

### Secrets and keys

- [ ] All secrets from Secrets Manager / a secret store, none in images or VCS (`make scan`, gitleaks).
- [ ] `KEK_PROVIDER=aws-kms` with a dedicated key; task role limited to `kms:Encrypt/Decrypt` with encryption context `purpose=sep-credential-dek`.
- [ ] `BACKUP_ENCRYPTION_KEY` stored outside the platform account.
- [ ] Connector CA generated offline; rotation plan known ([secret rotation](secret-rotation.md#connector-ca)).

### Data protection

- [ ] Daily `backup.sh` scheduled; RDS automated backups/PITR on; bucket with Object Lock.
- [ ] DR drill passed in staging with production-like data size; RTO recorded.
- [ ] Retention per plan configured (audit log retention, Phase 6).

### Operations

- [ ] OTLP endpoint, Prometheus scraping (`METRICS_PORT`s internal only), Grafana dashboard, alerts routed to on-call.
- [ ] `OTEL_TRACES_SAMPLE_RATIO` ≤ 0.1; `SENTRY_DSN` set; logs shipped and retained (90 days in Terraform).
- [ ] Capacity: `make perf` against staging meets the SLOs at expected peak (see [performance](../performance/README.md)).
- [ ] `DATABASE_POOL_SIZE` × replicas within PostgreSQL `max_connections`.
- [ ] Swagger and diagnostics disabled (`docker-compose.prod.yml` does this).

### Release

- [ ] Images tagged immutably (git SHA), scanned (`make scan` = 0 HIGH/CRITICAL fixable), SBOMs archived (`make sbom`).
- [ ] DAST (`make dast`) on staging with no High alerts.
- [ ] Migrations run as a one-off task **before** the new version starts (`migrate` image / ECS task).

## Deploying with Terraform (outline)

```bash
cd infrastructure/terraform/aws
# configure the backend (S3 + DynamoDB lock or HCP Terraform) in versions.tf
terraform init
terraform plan -var api_domain=sep.example.com -var acm_certificate_arn=... \
  -var image_registry=<account>.dkr.ecr.<region>.amazonaws.com -var image_tag=<git sha>
terraform apply
# populate external secrets (empty after apply):
aws secretsmanager put-secret-value --secret-id sep/production/converter-ai-api-key --secret-string ...
# create database roles and the forgejo database once (as the RDS master user),
# mirroring infrastructure/docker/postgres/init/*.sh, then run migrations:
aws ecs run-task --cluster sep-production --task-definition <migrate> --launch-type FARGATE ...
```

Not covered by the reference (decide per installation): DNS records, WAF on
the ALB, OpenSearch application user creation (mirror the `opensearch-init`
job), Forgejo initial admin creation (mirror `forgejo-init`), CI/CD pipeline
that builds, signs and pushes images, Grafana/Prometheus hosting.

## Single-host deployment

```bash
scripts/tls/generate-dev-certs.sh            # or install real certificates in infrastructure/tls/
export SEP_IMAGE_TAG=<git sha> OIDC_ISSUER=https://idp.example.com/realms/sep OIDC_AUDIENCE=sep-api \
       PLATFORM_PUBLIC_URL=https://sep.example.com GIT_HTTP_PUBLIC_URL=https://sep.example.com/git
docker compose -f docker-compose.yml -f docker-compose.tls.yml -f docker-compose.prod.yml \
  up -d --wait api worker converter connector-gateway forgejo opensearch
```

Verified locally (2026-11-21): services start with `NODE_ENV=production`,
PostgreSQL connections use TLS 1.3 and plaintext logins of the platform roles
are rejected by `pg_hba`, Redis accepts TLS only, the API serves HTTPS,
Swagger and diagnostics return 404, PostgreSQL/Redis publish no host ports.
Put a reverse proxy with a public certificate in front of the API. With the
HTTPS API in the TLS overlay, Forgejo webhooks to `http://api:3000` fail —
point `PLATFORM_INTERNAL_URL` at the HTTPS URL and trust the CA in Forgejo,
or terminate TLS at the proxy and keep the internal hop on the isolated network.
