#!/usr/bin/env bash
# Disaster-recovery drill (ADR-0021) on the LOCAL stack:
#   1. fingerprint the data (row counts per table, Git repositories, refs);
#   2. take an encrypted backup to S3/MinIO (RPO = now);
#   3. DESTROY the data volumes (PostgreSQL, Forgejo, OpenSearch, Redis);
#   4. restore from the object store only, re-index search;
#   5. compare fingerprints and measure RTO.
#
# The dev Keycloak volume is kept: in production the IdP is external and has
# its own backup (see docs/runbooks/disaster-recovery.md).
#
#   DRILL_CONFIRM=destroy-local-data scripts/backup/dr-drill.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
[[ "${DRILL_CONFIRM:-}" == "destroy-local-data" ]] || {
  echo "This drill deletes the local data volumes. Re-run with DRILL_CONFIRM=destroy-local-data." >&2
  exit 2
}
[[ -f .env ]] && { set -a; source .env; set +a; }
COMPOSE="${COMPOSE:-docker compose}"
SUPERUSER="${POSTGRES_SUPERUSER:-sep_admin}"
PROJECT="$($COMPOSE config --format json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).name))')"
REPORT="${DRILL_REPORT:-tests/security/reports/dr-drill.json}"
mkdir -p "$(dirname "$REPORT")"

fingerprint() {
  {
    $COMPOSE exec -T postgres psql -U "$SUPERUSER" -d "${POSTGRES_DB:-sep}" -tA -c "
      SELECT string_agg(format('%s=%s', c.relname,
             (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM %I', c.relname), false, true, '')))[1]::text),
             ' ' ORDER BY c.relname)
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r'"
    $COMPOSE exec -T postgres psql -U "$SUPERUSER" -d forgejo -tA -c "SELECT 'forgejo.repository=' || count(*) FROM repository"
    $COMPOSE exec -T forgejo sh -c 'cd /var/lib/gitea/git/repositories 2>/dev/null && for r in */*.git; do printf "%s:%s\n" "$r" "$(git --git-dir="$r" for-each-ref --format="%(objectname)" | sort | sha256sum | cut -c1-16)"; done' | sort
  } | tr ' ' '\n' | sed '/^$/d'
}

search_count() { $COMPOSE exec -T opensearch sh -c 'curl -s -u "admin:$OPENSEARCH_INITIAL_ADMIN_PASSWORD" "http://localhost:9200/_cat/count/sep-rules-*?h=count"' | tr -d '[:space:]'; }

echo "drill: fingerprinting" >&2
before="$(fingerprint)"
indexed_before="$(search_count)"
t0=$(date +%s)
id="$(scripts/backup/backup.sh)"
t1=$(date +%s)

echo "drill: destroying data volumes of project $PROJECT" >&2
$COMPOSE stop >/dev/null 2>&1
for volume in postgres-data forgejo-data opensearch-data redis-data; do
  containers="$(docker ps -aq --filter "volume=${PROJECT}_${volume}")"
  [[ -z "$containers" ]] || docker container rm $containers >/dev/null
  docker volume rm "${PROJECT}_${volume}" >/dev/null
done
t2=$(date +%s)

scripts/backup/restore.sh "$id"
t3=$(date +%s)
after="$(fingerprint)"
# Search is derived data: wait until every live rule is searchable again.
live_rules="$($COMPOSE exec -T postgres psql -U "$SUPERUSER" -d "${POSTGRES_DB:-sep}" -tAc 'SELECT count(*) FROM rules WHERE deleted_at IS NULL')"
for _ in $(seq 1 60); do [[ "$(search_count)" == "$live_rules" ]] && break; sleep 1; done
t4=$(date +%s)

indexed="$(search_count)"
diff_out="$(diff <(echo "$before") <(echo "$after") || true)"
node -e '
  const [id, backupS, restoreS, lines, diff, indexed, report, indexedBefore, liveRules, searchS] = process.argv.slice(1);
  const result = { backupId: id, backupSeconds: +backupS, restoreSeconds: +restoreS,
    fingerprintEntries: +lines, identical: diff === "", diff: diff || undefined, searchDocuments: { before: indexedBefore, after: indexed, liveRules: +liveRules }, searchReadySeconds: +searchS,
    at: new Date().toISOString() };
  require("fs").writeFileSync(report, JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
  process.exit(diff === "" && +indexed === +liveRules ? 0 : 1);
' "$id" "$((t1 - t0))" "$((t3 - t2))" "$(echo "$before" | wc -l | tr -d ' ')" "$diff_out" "$indexed" "$REPORT" "$indexed_before" "$live_rules" "$((t4 - t3))"
