# ADR-0021: Production operations — backups and DR, TLS, KMS, deployment

- Status: Accepted
- Date: 2026-11-22
- Builds on: ADR-0004, ADR-0007, ADR-0015, ADR-0019

## Context

Phase 7: backup/restore, disaster recovery, TLS everywhere, KMS-backed
secret encryption, production deployment with Terraform and operational
documentation. Approved infrastructure: Docker, Docker Compose, Terraform,
CI/CD, S3-compatible object storage.

## Decision

### Backups and disaster recovery

- **What is backed up**: the platform database (`pg_dump` custom format), the
  Forgejo database and Forgejo repository data (all Git content). OpenSearch is
  derived data and is rebuilt by re-indexing; Redis holds only queues and
  counters (in-flight jobs are retried or re-requested after a restore).
- **Encryption**: every artefact is encrypted client-side with AES-256-GCM
  (`BACKUP_ENCRYPTION_KEY`, key id in the header, chunked so restores stream)
  before it leaves the host; a manifest records SHA-256 of every encrypted
  artefact, the migration version and the time.
- **Storage**: S3-compatible object storage (MinIO locally; S3 with SSE-KMS,
  versioning, object lock and lifecycle rules in Terraform).
- The manifest is authenticated with an HMAC derived from the backup key
  (`manifest.sig`); chunk AAD binds key id, chunk index and a final flag.
- **Restore** (`scripts/backup/restore.sh`) verifies signature and checksums,
  restores into an empty stack, applies pending migrations and rebuilds search
  from PostgreSQL (`SYNC_REPOSITORY_SEARCH` jobs via the `reindex-search` CLI —
  the incremental indexer would skip unchanged rules).
- **DR drill** (`scripts/backup/dr-drill.sh`) runs backup → destroy volumes →
  restore → fingerprint comparison (row counts per table, Git refs, searchable
  rules) and records timings; CI runs it on every integration run.
- Targets: RPO ≤ 24 h with daily backups (≤ 15 min with managed PostgreSQL
  point-in-time recovery in production), RTO ≤ 4 h.

### TLS

- Public traffic terminates TLS at the load balancer (Terraform) or in the
  API itself (`TLS_CERT_FILE`/`TLS_KEY_FILE`); the connector gateway always
  terminates mTLS itself (ADR-0016).
- PostgreSQL and Redis connections require TLS in production (configuration
  validation: `sslmode` ∈ require/verify-ca/verify-full, `REDIS_TLS=true`;
  certificate verification through Prisma `sslaccept=strict` + CA bundle and
  `REDIS_TLS_CA_FILE`). An explicit `ALLOW_INSECURE_INTERNAL_TRANSPORT=true`
  exists for single-host installs on an isolated network.
- `docker-compose.tls.yml` runs the local stack that way (local CA from
  `scripts/tls/generate-dev-certs.sh`, `hostssl`-only platform roles).

### KMS

- `KeyEncryptionKeyProvider` gets a KMS implementation (`KEK_PROVIDER=aws-kms`,
  `AWS_KMS_KEYS=id=arn,…`). The encryption context carries
  `purpose=sep-credential-dek` and a SHA-256 binding of the row's associated
  data; IAM can require the purpose. The KMS client is injected (structural
  subset of AWS SDK v3, loaded lazily); throttling/network errors propagate as
  retryable, invalid ciphertext maps to `SecretDecryptionError`.
- A composite provider keeps local-KEK envelopes readable after switching to
  KMS. KEK rotation re-wraps every envelope with the worker CLI
  `rewrap-credentials` (dry run, `--apply`, `--verify`; counts only).

### Deployment

- Terraform (`infrastructure/terraform/aws`) describes an AWS reference
  environment: three-tier VPC (public / private / data subnets without
  internet route), RDS PostgreSQL 17 (Multi-AZ, KMS, `rds.force_ssl`, PITR,
  managed master password), ElastiCache Redis (TLS + AUTH, `noeviction`),
  OpenSearch (VPC, HTTPS only, fine-grained access), EFS for Forgejo
  repositories, an S3 backup bucket (SSE-KMS, versioning, Object Lock,
  lifecycle, TLS-only policy), per-purpose KMS keys, Secrets Manager entries,
  ECS Fargate services (read-only root, all capabilities dropped) behind an
  HTTPS ALB, and an NLB passing TCP through to the connector gateway (mTLS).
- `docker-compose.prod.yml` is a single-host overlay: `NODE_ENV=production`
  (unsafe settings refused at start-up), no dev Keycloak dependency, no
  published data-store ports, Swagger/diagnostics off, image tags required.
  Secrets come from the environment (`--env-file`); Docker secrets files are
  not used.

## Consequences

- The Terraform code is validated (`terraform validate`, `fmt`, Trivy
  misconfiguration scan in CI) but has not been applied to a real account in
  this repository; the RDS CA bundle must be added to the images.
- Operational procedures live in `docs/runbooks` and are exercised by the DR
  drill and the scripts' tests.
