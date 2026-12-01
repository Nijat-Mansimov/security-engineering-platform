#!/usr/bin/env bash
# Runs tests/integration against an already running stack (make up).
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ -f .env ]]; then
  set -a; source .env; set +a
fi

export API_URL="${API_URL:-http://127.0.0.1:${API_PORT:-13000}}"
export CONVERTER_URL="${CONVERTER_URL:-http://127.0.0.1:${CONVERTER_PORT:-18000}}"
export DIAGNOSTICS_TOKEN="${DIAGNOSTICS_TOKEN:-}"
export COMPOSE="${COMPOSE:-docker compose}"
export KEYCLOAK_URL="${KEYCLOAK_URL:-http://localhost:${KEYCLOAK_PORT:-18080}}"
export KEYCLOAK_ADMIN_PASSWORD DATABASE_URL

export FAKE_SIEM_URL="${FAKE_SIEM_URL:-http://127.0.0.1:${FAKE_SIEM_PORT:-18088}}"
export CONNECTOR_GATEWAY_URL="${CONNECTOR_GATEWAY_URL:-https://127.0.0.1:${CONNECTOR_GATEWAY_PORT:-18443}}"
export CONNECTOR_CA_CERT BILLING_WEBHOOK_SECRET FORGEJO_DEDICATED_ADMIN_PASSWORD

# Phase 5 test dependencies: SIEM contract stub and the connector agent image.
$COMPOSE --profile testing up -d --wait fake-siem forgejo-dedicated
$COMPOSE --profile testing run --rm forgejo-dedicated-init >/dev/null
$COMPOSE --profile connector build connector-agent >/dev/null

# Sequential: suites share the stack (rate limits, deactivation tests).
node --test --test-concurrency=1 'tests/integration/**/*.test.mjs' 'tests/isolation/**/*.test.mjs' 'tests/security/**/*.test.mjs'
