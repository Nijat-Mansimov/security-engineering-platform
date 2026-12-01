# Backup, restore and disaster recovery

Design: [ADR-0021](../adr/0021-production-operations.md). Scripts:
`scripts/backup/` (`backup.sh`, `restore.sh`, `dr-drill.sh`, `crypt.mjs`).

## What is protected

| Data                                                                                | Where it lives            | Backup                               | Notes                                                                                                            |
| ----------------------------------------------------------------------------------- | ------------------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| Platform state (tenants, rules index, deployments, audit, credentials as envelopes) | PostgreSQL `sep`          | `pg_dump -Fc`, encrypted             | superuser dump: tables use FORCE ROW LEVEL SECURITY                                                              |
| Forgejo metadata                                                                    | PostgreSQL `forgejo`      | `pg_dump -Fc`, encrypted             |                                                                                                                  |
| Git repositories (detections as code)                                               | Forgejo data volume / EFS | `tar` of `/var/lib/gitea`, encrypted | source of truth for rules                                                                                        |
| Search index                                                                        | OpenSearch                | **not backed up** — rebuilt          | `reindex-search` CLI after restore                                                                               |
| Queues, rate-limit and usage counters                                               | Redis                     | not backed up                        | in-flight jobs are retried / re-requested; current-month live API counter restarts from the last flush (≤ 5 min) |
| Identities                                                                          | external IdP              | IdP's own backup                     | the dev Keycloak volume is not part of the backup                                                                |
| Dedicated Forgejo instances (ADR-0019)                                              | customer/operator-run     | operator's responsibility            | registration data is in the platform DB                                                                          |

## Format and keys

Each backup is a directory `<bucket>/<UTC id>/`:

- `platform.dump.sepb`, `forgejo.dump.sepb`, `forgejo-data.tar.sepb` —
  AES-256-GCM in 1 MiB chunks; each chunk's AAD binds key id, index and a
  final flag, so tampering, truncation and re-ordering are detected;
- `manifest.json` — format, id, time, last applied migration, key id, size and
  SHA-256 of every file; `manifest.sig` — HMAC-SHA256 of the manifest.

`BACKUP_ENCRYPTION_KEY` is a keyring `id:64hex[,id:64hex…]`; the first key
encrypts, all keys can decrypt. Keep it **outside** the backed-up systems
(password manager / Secrets Manager in another account). Without it backups are
unrecoverable.

## Taking a backup

```bash
make backup                                   # local: starts MinIO (profile backup), prints the backup id
BACKUP_LOCAL_DIR=/secure/path scripts/backup/backup.sh   # also keep a local copy
```

Production: run `backup.sh` as a scheduled task with `BACKUP_S3_ENDPOINT`,
`BACKUP_S3_BUCKET`, `BACKUP_S3_ACCESS_KEY`/`BACKUP_S3_SECRET_KEY` (or an
instance role with the Terraform `backup` policy). The bucket has versioning,
SSE-KMS, Object Lock (governance, `backup_retention_days`) and a lifecycle
rule. With RDS, automated snapshots + point-in-time recovery cover the
database between logical backups.

## Restoring

Restore into an **empty** stack (new environment or after data loss):

```bash
make restore BACKUP_ID=20261121T213502Z
scripts/backup/restore.sh --dir /secure/path/20261121T213502Z   # from a local copy
```

`restore.sh`:

1. downloads the files, verifies `manifest.sig` and every SHA-256 — refuses
   on any mismatch;
2. starts PostgreSQL/Redis, stops API, worker, gateway and Forgejo;
3. restores both databases in single transactions (`--exit-on-error`);
4. restores the Forgejo data;
5. starts the stack (the migrate job applies newer migrations, if any);
6. queues a search rebuild for every repository (`reindex-search` CLI).

After a restore:

- check `GET /api/v1/health/ready` and the Grafana dashboard;
- connector agents reconnect by themselves (certificates are in the DB);
- deployments that were `RUNNING` at backup time are retried by the worker
  or must be requested again;
- if the restore point is older than the last KEK rotation, keep the old KEK
  in the keyring until `rewrap-credentials --verify` reports no stale envelopes.

## Disaster-recovery drill

```bash
DRILL_CONFIRM=destroy-local-data make dr-drill
```

The drill fingerprints the data (row count of every table, Forgejo repository
count, a hash of every repository's refs), takes a backup, **deletes** the
PostgreSQL, Forgejo, OpenSearch and Redis volumes, restores from object storage
only, waits until every live rule is searchable again and compares. It exits
non-zero on any difference and writes `tests/security/reports/dr-drill.json`.
CI runs it on every integration run.

Last measured (local, 2026-11-21, 18 repositories, 73 fingerprint entries):

| Step                        | Time                                   |
| --------------------------- | -------------------------------------- |
| Backup (encrypt + upload)   | 2–3 s                                  |
| Restore (verify → stack up) | 33 s                                   |
| Search searchable again     | 3 s                                    |
| Result                      | identical, 11/11 live rules searchable |

Production RTO is dominated by provisioning (Terraform) and data size; the
4 h target assumes the infrastructure exists or is re-created from Terraform
and dumps up to tens of GB.

## Full region loss (AWS reference)

1. Re-create the environment in another region from Terraform (state backend
   must be replicated) with the same KMS key policy (multi-region keys or a
   new key + rewrap from the local fallback keyring).
2. Copy the latest backup (S3 cross-region replication recommended) and run
   `restore.sh` from a host/task in the new VPC.
3. Update DNS for the API and the connector gateway; agents follow DNS (their
   pinned CA is unchanged).
