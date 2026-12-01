#!/usr/bin/env bash
# Local CA + server certificates for the TLS override (docker-compose.tls.yml).
# Development only: production uses managed certificates (RDS/ElastiCache CA,
# ACM at the load balancer) — see docs/runbooks/production-readiness.md.
set -euo pipefail
cd "$(dirname "$0")/../.."
DIR=infrastructure/tls/dev
mkdir -p "$DIR"
[[ -f "$DIR/ca.crt" ]] && { echo "certificates exist in $DIR"; exit 0; }
openssl req -x509 -newkey rsa:3072 -nodes -days 365 -subj "/CN=SEP dev CA" \
  -keyout "$DIR/ca.key" -out "$DIR/ca.crt" 2>/dev/null
for name in postgres redis api; do
  openssl req -newkey rsa:2048 -nodes -subj "/CN=$name" -keyout "$DIR/$name.key" -out "$DIR/$name.csr" 2>/dev/null
  printf 'subjectAltName=DNS:%s,DNS:localhost,IP:127.0.0.1\nextendedKeyUsage=serverAuth\n' "$name" > "$DIR/$name.ext"
  openssl x509 -req -in "$DIR/$name.csr" -CA "$DIR/ca.crt" -CAkey "$DIR/ca.key" -CAcreateserial \
    -days 365 -extfile "$DIR/$name.ext" -out "$DIR/$name.crt" 2>/dev/null
done
chmod 644 "$DIR"/*.crt "$DIR"/*.key
echo "certificates written to $DIR"
