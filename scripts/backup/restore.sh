#!/usr/bin/env bash
# Restores an encrypted backup into an EMPTY stack (ADR-0021):
#
#   scripts/backup/restore.sh <backup-id>            from S3 (MinIO locally)
#   scripts/backup/restore.sh --dir <path>           from a local copy
#
# Order: verify manifest signature and checksums -> start PostgreSQL only ->
# restore platform + Forgejo databases -> restore Forgejo data -> start the
# stack (migrations are a no-op or apply newer ones) -> re-index search.
set -euo pipefail
cd "$(dirname "$0")/../.."
[[ -f .env ]] && { set -a; source .env; set +a; }

COMPOSE="${COMPOSE:-docker compose}"
DB="${POSTGRES_DB:-sep}"
SUPERUSER="${POSTGRES_SUPERUSER:-sep_admin}"
S3_ENDPOINT="${BACKUP_S3_ENDPOINT:-http://minio:9000}"
S3_BUCKET="${BACKUP_S3_BUCKET:-sep-backups}"
S3_ACCESS_KEY="${BACKUP_S3_ACCESS_KEY:-sep-backup}"
S3_SECRET_KEY="${BACKUP_S3_SECRET_KEY:-${MINIO_ROOT_PASSWORD:-}}"
MC_IMAGE="${MC_IMAGE:-minio/mc:RELEASE.2025-08-13T08-35-41Z}"
NETWORK="${BACKUP_NETWORK:-sep_default}"
: "${BACKUP_ENCRYPTION_KEY:?BACKUP_ENCRYPTION_KEY is required}"

WORK="$(mktemp -d "${TMPDIR:-/tmp}/sep-restore.XXXXXX")"
trap 'rm -rf -- "$WORK"' EXIT

if [[ "${1:-}" == "--dir" ]]; then
  [[ -d "${2:-}" ]] || { echo "usage: $0 --dir <path>" >&2; exit 2; }
  cp "$2"/* "$WORK/"
else
  id="${1:?usage: $0 <backup-id> | --dir <path>}"
  [[ "$id" =~ ^[0-9]{8}T[0-9]{6}Z$ ]] || { echo "invalid backup id" >&2; exit 2; }
  : "${S3_SECRET_KEY:?BACKUP_S3_SECRET_KEY (or MINIO_ROOT_PASSWORD) is required}"
  mc() { docker run --rm -i --network "$NETWORK" -e MC_HOST_backup="${S3_ENDPOINT/:\/\//://$S3_ACCESS_KEY:$S3_SECRET_KEY@}" "$MC_IMAGE" "$@"; }
  for name in manifest.json manifest.sig platform.dump.sepb forgejo.dump.sepb forgejo-data.tar.sepb; do
    mc cat "backup/$S3_BUCKET/$id/$name" > "$WORK/$name"
  done
fi

echo "restore: verifying manifest signature and checksums" >&2
expected="$(cat "$WORK/manifest.sig")"
actual="$(node scripts/backup/crypt.mjs sign "$WORK/manifest.json")"
[[ "$expected" == "$actual" ]] || { echo "restore: manifest signature mismatch — refusing" >&2; exit 1; }
node - "$WORK" <<'NODE'
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const dir = process.argv[2];
const manifest = JSON.parse(readFileSync(`${dir}/manifest.json`, 'utf8'));
if (manifest.format !== 'sep-backup/v1') throw new Error('unknown backup format');
for (const file of manifest.files) {
  const sha = createHash('sha256').update(readFileSync(`${dir}/${file.name}`)).digest('hex');
  if (sha !== file.sha256) { console.error(`checksum mismatch: ${file.name}`); process.exit(1); }
}
console.error(`restore: backup ${manifest.id} (migration ${manifest.migration}) verified`);
NODE
dec() { node scripts/backup/crypt.mjs decrypt < "$WORK/$1"; }

started=$(date +%s)
$COMPOSE up -d --wait postgres redis >/dev/null
for svc in api worker connector-gateway forgejo; do $COMPOSE stop "$svc" >/dev/null 2>&1 || true; done

echo "restore: platform database" >&2
dec platform.dump.sepb | $COMPOSE exec -T postgres pg_restore -U "$SUPERUSER" -d "$DB" --clean --if-exists --single-transaction --exit-on-error
echo "restore: Forgejo database" >&2
dec forgejo.dump.sepb | $COMPOSE exec -T postgres pg_restore -U "$SUPERUSER" -d forgejo --clean --if-exists --single-transaction --exit-on-error
echo "restore: Forgejo data" >&2
dec forgejo-data.tar.sepb | $COMPOSE run --rm -T --no-deps --entrypoint sh forgejo -c 'tar -C /var/lib/gitea -xf -'

echo "restore: starting the stack" >&2
$COMPOSE up -d --wait api worker converter connector-gateway keycloak forgejo opensearch >/dev/null
echo "restore: re-indexing search" >&2
$COMPOSE exec -T worker node apps/worker/dist/cli/reindex-search.js >&2
echo "restore: done in $(( $(date +%s) - started ))s" >&2
