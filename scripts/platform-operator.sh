#!/usr/bin/env bash
# Grants or revokes the platform-operator role (ADR-0017). The runtime role
# cannot write platform_operators; this runs as the migration role inside the
# database container, so it needs operator access to the deployment.
#
#   scripts/platform-operator.sh grant <username> [note]
#   scripts/platform-operator.sh revoke <username>
#   scripts/platform-operator.sh list
set -euo pipefail
cd "$(dirname "$0")/.."

COMPOSE="${COMPOSE:-docker compose}"
DB="${POSTGRES_DB:-sep}"
action="${1:-}"
username="${2:-}"
note="${3:-granted by scripts/platform-operator.sh}"

psql_run() {
  $COMPOSE exec -T postgres psql -v ON_ERROR_STOP=1 -U sep_migrator -d "$DB" "$@"
}

case "$action" in
  grant|revoke)
    [[ "$username" =~ ^[a-z0-9-]{1,39}$ ]] || { echo "invalid username" >&2; exit 2; }
    if [[ "$action" == grant ]]; then
      psql_run -v u="$username" -v n="$note" <<'SQL'
INSERT INTO platform_operators (user_id, note)
SELECT id, :'n' FROM users WHERE username = :'u' AND kind = 'HUMAN'
ON CONFLICT (user_id) DO NOTHING
RETURNING user_id;
SQL
    else
      psql_run -v u="$username" <<'SQL'
DELETE FROM platform_operators WHERE user_id = (SELECT id FROM users WHERE username = :'u') RETURNING user_id;
SQL
    fi
    ;;
  list)
    psql_run -c "SELECT u.username, p.granted_at, p.note FROM platform_operators p JOIN users u ON u.id = p.user_id ORDER BY p.granted_at"
    ;;
  *)
    echo "usage: $0 grant <username> [note] | revoke <username> | list" >&2
    exit 2
    ;;
esac
