#!/usr/bin/env node
// Configures "Continue with GitHub / Google / Microsoft" in the local Keycloak
// realm from OAuth app credentials in .env (never committed):
//
//   make social-login        (= node --env-file=.env scripts/keycloak-social-login.mjs)
//
// A provider is created/updated and enabled when BOTH its client id and secret
// are set; otherwise an existing one is disabled so its button disappears from
// the sign-in page. Secrets are sent only to Keycloak's admin API and are never
// printed. Redirect URI to register at each provider:
//   http://localhost:${KEYCLOAK_PORT}/realms/sep/broker/<alias>/endpoint
//
// Tenant SSO brokers (alias "sso-<tenant>") are never touched.

const REALM = 'sep';
const base = process.env.KEYCLOAK_URL ?? `http://localhost:${process.env.KEYCLOAK_PORT ?? '18080'}`;
const adminPassword = process.env.KEYCLOAK_ADMIN_PASSWORD;
if (!adminPassword) {
  console.error(
    'KEYCLOAK_ADMIN_PASSWORD is not set (run via `make social-login` or with --env-file=.env).',
  );
  process.exit(1);
}

/**
 * trustEmail: GitHub only returns a verified primary e-mail and Google asserts
 * email_verified, so their addresses may link to an existing account. Microsoft's
 * multi-tenant "common" endpoint can carry unverified e-mail claims (nOAuth), so
 * Keycloak re-verifies before linking.
 */
const PROVIDERS = [
  {
    alias: 'github',
    providerId: 'github',
    displayName: 'GitHub',
    env: 'GITHUB',
    trustEmail: true,
    config: {},
  },
  {
    alias: 'google',
    providerId: 'google',
    displayName: 'Google',
    env: 'GOOGLE',
    trustEmail: true,
    config: {},
  },
  {
    alias: 'microsoft',
    providerId: 'microsoft',
    displayName: 'Microsoft',
    env: 'MICROSOFT',
    trustEmail: false,
    // "common" = work/school accounts and personal accounts (Outlook.com, Hotmail, Live).
    config: { tenantId: process.env.MICROSOFT_OAUTH_TENANT || 'common' },
  },
];

async function call(path, init = {}, token) {
  const res = await fetch(`${base}${path}`, {
    ...init,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(init.body && typeof init.body === 'string' ? { 'content-type': 'application/json' } : {}),
      ...init.headers,
    },
  });
  if (!res.ok && res.status !== 404) {
    throw new Error(
      `${init.method ?? 'GET'} ${path} → ${res.status} ${(await res.text()).slice(0, 300)}`,
    );
  }
  return res;
}

const tokenRes = await call('/realms/master/protocol/openid-connect/token', {
  method: 'POST',
  body: new URLSearchParams({
    grant_type: 'password',
    client_id: 'admin-cli',
    username: process.env.KEYCLOAK_ADMIN_USER ?? 'admin',
    password: adminPassword,
  }),
});
const { access_token: token } = await tokenRes.json();
const instances = `/admin/realms/${REALM}/identity-provider/instances`;

for (const p of PROVIDERS) {
  const clientId = process.env[`${p.env}_OAUTH_CLIENT_ID`]?.trim();
  const clientSecret = process.env[`${p.env}_OAUTH_CLIENT_SECRET`]?.trim();
  const existing = await call(`${instances}/${p.alias}`, {}, token);
  const current = existing.status === 404 ? null : await existing.json();

  if (!clientId || !clientSecret) {
    if (current?.enabled) {
      await call(
        `${instances}/${p.alias}`,
        { method: 'PUT', body: JSON.stringify({ ...current, enabled: false }) },
        token,
      );
      console.log(`${p.displayName}: disabled (no ${p.env}_OAUTH_CLIENT_ID / _SECRET in .env)`);
    } else {
      console.log(`${p.displayName}: skipped (no ${p.env}_OAUTH_CLIENT_ID / _SECRET in .env)`);
    }
    continue;
  }

  const body = {
    alias: p.alias,
    providerId: p.providerId,
    displayName: p.displayName,
    enabled: true,
    trustEmail: p.trustEmail,
    storeToken: false,
    linkOnly: false,
    hideOnLogin: false,
    firstBrokerLoginFlowAlias: 'first broker login',
    config: {
      ...(current?.config ?? {}),
      ...p.config,
      clientId,
      clientSecret,
      syncMode: 'IMPORT',
      guiOrder: String(PROVIDERS.indexOf(p)),
    },
  };
  if (current) {
    await call(
      `${instances}/${p.alias}`,
      { method: 'PUT', body: JSON.stringify({ ...current, ...body }) },
      token,
    );
  } else {
    await call(instances, { method: 'POST', body: JSON.stringify(body) }, token);
  }
  console.log(
    `${p.displayName}: enabled — redirect URI ${base}/realms/${REALM}/broker/${p.alias}/endpoint`,
  );
}
