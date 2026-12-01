#!/usr/bin/env bash
# Creates .env from .env.example, replacing every *_PASSWORD / *_TOKEN value
# __GENERATE__ (or empty) with
# a random 256-bit hex value (URL-safe, so it can be embedded in connection
# URLs). Also appends host-side connection URLs for running the Node services
# outside Docker. An existing .env is never overwritten (unless --force): only
# variables newly added to .env.example are appended.
set -euo pipefail

cd "$(dirname "$0")/.."

command -v openssl >/dev/null || { echo "openssl is required" >&2; exit 1; }

CA_CERT_B64=""
CA_KEY_B64=""
generate_connector_ca() {
  # Connector CA (ADR-0016): ECDSA P-256, 10 years, path length 0. Generated
  # once; certificate and PKCS#8 key are stored base64-encoded (single line).
  [[ -n "$CA_CERT_B64" ]] && return 0
  local dir
  dir="$(mktemp -d)"
  openssl ecparam -name prime256v1 -genkey -noout 2>/dev/null | openssl pkcs8 -topk8 -nocrypt -out "$dir/key.pem"
  openssl req -x509 -new -key "$dir/key.pem" -sha256 -days 3650 \
    -subj "/O=Security Engineering Platform/CN=SEP Connector CA" \
    -addext "basicConstraints=critical,CA:TRUE,pathlen:0" \
    -addext "keyUsage=critical,keyCertSign,cRLSign" -out "$dir/ca.pem" 2>/dev/null
  CA_CERT_B64="$(base64 < "$dir/ca.pem" | tr -d '\n')"
  CA_KEY_B64="$(base64 < "$dir/key.pem" | tr -d '\n')"
  rm -rf "$dir"
}

secret_for() {
  # $1 = placeholder value from .env.example
  case "$1" in
    __GENERATE_COMPLEX__) printf 'Sep!%sA9' "$(openssl rand -hex 32)" ;;
    __GENERATE_KEK__) printf 'k1:%s' "$(openssl rand -hex 32)" ;;
    __GENERATE_CA_CERT__) generate_connector_ca; printf '%s' "$CA_CERT_B64" ;;
    __GENERATE_CA_KEY__) generate_connector_ca; printf '%s' "$CA_KEY_B64" ;;
    *) openssl rand -hex 32 ;;
  esac
}

is_placeholder() {
  [[ "$1" =~ ^__GENERATE(_COMPLEX|_KEK|_CA_CERT|_CA_KEY)?__$ ]]
}

# Certificate and key must come from the same run: generate them in this shell
# (secret_for runs in subshells, which cannot share state).
if ! grep -q '^CONNECTOR_CA_CERT=' .env 2>/dev/null; then
  generate_connector_ca
fi

# Existing .env: keep every value, only append variables that were added to
# .env.example since it was generated (new secrets get random values).
if [[ -f .env && "${1:-}" != "--force" ]]; then
  added=0
  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ "$line" =~ ^([A-Z0-9_]+)=(.*)$ ]] || continue
    key="${BASH_REMATCH[1]}"
    value="${BASH_REMATCH[2]}"
    grep -q "^${key}=" .env && continue
    if is_placeholder "$value" || [[ "$key" =~ _(PASSWORD|TOKEN)$ && -z "$value" ]]; then
      printf '%s=%s\n' "$key" "$(secret_for "$value")" >> .env
    else
      printf '%s\n' "$line" >> .env
    fi
    added=$((added + 1))
  done < .env.example
  # shellcheck disable=SC1091
  set -a; source .env; set +a
  if ! grep -q '^OIDC_ISSUER=' .env; then
    printf 'OIDC_ISSUER=http://localhost:%s/realms/sep\n' "${KEYCLOAK_PORT:-18080}" >> .env
    added=$((added + 1))
  fi
  echo ".env exists — kept existing values, added ${added} new variable(s). Use --force to regenerate everything (requires 'make reset')."
  exit 0
fi

umask 077
tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT

while IFS= read -r line || [[ -n "$line" ]]; do
  if [[ "$line" =~ ^([A-Z0-9_]+)=(.*)$ ]]; then
    key="${BASH_REMATCH[1]}"
    value="${BASH_REMATCH[2]}"
    if is_placeholder "$value" || [[ "$key" =~ _(PASSWORD|TOKEN)$ && -z "$value" ]]; then
      printf '%s=%s\n' "$key" "$(secret_for "$value")"
      continue
    fi
  fi
  printf '%s\n' "$line"
done < .env.example > "$tmp"

# shellcheck disable=SC1090
set -a; source "$tmp"; set +a

cat >> "$tmp" <<EOF

# --- Host-side connection settings (generated; used by 'make dev-api' / 'make dev-worker') ---
DATABASE_URL=postgresql://sep_app:${SEP_APP_PASSWORD}@127.0.0.1:${POSTGRES_PORT}/${POSTGRES_DB}?schema=public
MIGRATION_DATABASE_URL=postgresql://sep_migrator:${SEP_MIGRATOR_PASSWORD}@127.0.0.1:${POSTGRES_PORT}/${POSTGRES_DB}?schema=public
REDIS_HOST=127.0.0.1
OIDC_ISSUER=http://localhost:${KEYCLOAK_PORT}/realms/sep
EOF

mv "$tmp" .env
trap - EXIT
chmod 600 .env
echo "Generated .env with fresh random secrets (mode 600)."
