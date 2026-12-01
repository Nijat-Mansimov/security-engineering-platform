#!/usr/bin/env bash
# Encrypted backup of the platform (ADR-0021):
#   platform DB + Forgejo DB (pg_dump custom format) + Forgejo data (all Git
#   repositories), each encrypted client-side (AES-256-GCM, crypt.mjs), with a
#   signed manifest, uploaded to S3-compatible storage (MinIO locally).
#
#   scripts/backup/backup.sh            -> prints the backup id (UTC timestamp)
#   BACKUP_LOCAL_DIR=/path scripts/backup/backup.sh   also keeps a local copy
#
# Requires: running stack, `minio` (profile backup) or BACKUP_S3_* settings,
# BACKUP_ENCRYPTION_KEY. Dumps run as the database superuser because tables use
# FORCE ROW LEVEL SECURITY (a dump as an RLS-subject role would be incomplete).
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
: "${S3_SECRET_KEY:?BACKUP_S3_SECRET_KEY (or MINIO_ROOT_PASSWORD) is required}"

ID="$(date -u +%Y%m%dT%H%M%SZ)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/sep-backup.XXXXXX")"
trap 'rm -rf -- "$WORK"' EXIT
started=$(date +%s)
enc() { node scripts/backup/crypt.mjs encrypt; }

echo "backup $ID: dumping platform database" >&2
$COMPOSE exec -T postgres pg_dump -U "$SUPERUSER" -d "$DB" -Fc | enc > "$WORK/platform.dump.sepb"
echo "backup $ID: dumping Forgejo database" >&2
$COMPOSE exec -T postgres pg_dump -U "$SUPERUSER" -d forgejo -Fc | enc > "$WORK/forgejo.dump.sepb"
echo "backup $ID: archiving Forgejo data (Git repositories)" >&2
$COMPOSE exec -T forgejo tar -C /var/lib/gitea --exclude=./tmp -cf - . | enc > "$WORK/forgejo-data.tar.sepb"

migration="$($COMPOSE exec -T postgres psql -U "$SUPERUSER" -d "$DB" -tAc \
  "SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY migration_name DESC LIMIT 1")"
key_id="${BACKUP_ENCRYPTION_KEY%%:*}"

node - "$WORK" "$ID" "$migration" "$key_id" <<'NODE'
const { createHash } = require('node:crypto');
const { readFileSync, readdirSync, statSync, writeFileSync } = require('node:fs');
const [dir, id, migration, keyId] = process.argv.slice(2);
const files = readdirSync(dir).filter((f) => f.endsWith('.sepb')).sort().map((name) => ({
  name,
  bytes: statSync(`${dir}/${name}`).size,
  sha256: createHash('sha256').update(readFileSync(`${dir}/${name}`)).digest('hex'),
}));
writeFileSync(`${dir}/manifest.json`, JSON.stringify({
  format: 'sep-backup/v1', id, createdAt: new Date().toISOString(), migration, encryptionKeyId: keyId, files,
}, null, 2));
NODE
node scripts/backup/crypt.mjs sign "$WORK/manifest.json" > "$WORK/manifest.sig"

if [[ -n "${BACKUP_LOCAL_DIR:-}" ]]; then
  mkdir -p "$BACKUP_LOCAL_DIR/$ID" && cp "$WORK"/* "$BACKUP_LOCAL_DIR/$ID/"
fi

echo "backup $ID: uploading to $S3_ENDPOINT/$S3_BUCKET" >&2
# Each file is streamed through stdin (no bind mount: works with remote Docker
# hosts too). Credentials travel in the container environment, never in argv.
mc() { docker run --rm -i --network "$NETWORK" -e MC_HOST_backup="${S3_ENDPOINT/:\/\//://$S3_ACCESS_KEY:$S3_SECRET_KEY@}" "$MC_IMAGE" "$@"; }
mc mb --ignore-existing "backup/$S3_BUCKET" >/dev/null
for file in "$WORK"/*; do mc pipe --quiet "backup/$S3_BUCKET/$ID/$(basename "$file")" < "$file" >/dev/null; done

size=$(du -sk "$WORK" | cut -f1)
echo "backup $ID: done in $(( $(date +%s) - started ))s, ${size} KiB encrypted" >&2
echo "$ID"
