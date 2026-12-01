#!/bin/sh
# Writes /config.js (public runtime configuration) from SEP_* environment variables.
set -eu
json_escape() { printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'; }
mkdir -p /tmp/sep-runtime
cat > /tmp/sep-runtime/config.js <<JS
window.__SEP_CONFIG__ = {
  oidcAuthority: "$(json_escape "${SEP_OIDC_AUTHORITY}")",
  oidcClientId: "$(json_escape "${SEP_OIDC_CLIENT_ID}")",
  oidcScope: "$(json_escape "${SEP_OIDC_SCOPE}")",
  apiBase: "/api/v1",
  publicUrl: "$(json_escape "${SEP_PUBLIC_URL:-}")"
};
JS
# Origin of the identity provider for the Content-Security-Policy (connect/frame).
SEP_OIDC_ORIGIN=$(printf '%s' "$SEP_OIDC_AUTHORITY" | sed -E 's#^(https?://[^/]+).*#\1#')
export SEP_OIDC_ORIGIN
sed -i "s#__SEP_OIDC_ORIGIN__#${SEP_OIDC_ORIGIN}#g" /etc/nginx/conf.d/default.conf
