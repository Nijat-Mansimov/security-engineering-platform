// Creates throw-away users in the local dev realm and obtains real OIDC access
// tokens for them (password grant, enabled only for the dev test client).
import { randomBytes } from 'node:crypto';
import { KEYCLOAK_ADMIN_PASSWORD, KEYCLOAK_URL } from './env.mjs';

const REALM = 'sep';
const TEST_CLIENT = 'sep-integration-tests';

async function form(url, params) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`token request failed: ${res.status} ${body.error ?? ''}`);
  return body;
}

let adminTokenPromise;
export function adminToken() {
  adminTokenPromise ??= form(`${KEYCLOAK_URL}/realms/master/protocol/openid-connect/token`, {
    grant_type: 'password',
    client_id: 'admin-cli',
    username: 'admin',
    password: KEYCLOAK_ADMIN_PASSWORD,
  }).then((b) => b.access_token);
  return adminTokenPromise;
}

/** Creates a realm user with a random password and returns a token factory. */
export async function createUser(prefix) {
  const username = `${prefix}-${randomBytes(4).toString('hex')}`;
  const password = randomBytes(18).toString('base64url');
  const res = await fetch(`${KEYCLOAK_URL}/admin/realms/${REALM}/users`, {
    method: 'POST',
    headers: { authorization: `Bearer ${await adminToken()}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      username,
      email: `${username}@example.test`,
      emailVerified: true,
      firstName: prefix,
      lastName: 'Test',
      enabled: true,
      credentials: [{ type: 'password', value: password, temporary: false }],
    }),
  });
  if (res.status !== 201)
    throw new Error(`user creation failed: ${res.status} ${await res.text()}`);
  const tokens = () =>
    form(`${KEYCLOAK_URL}/realms/${REALM}/protocol/openid-connect/token`, {
      grant_type: 'password',
      client_id: TEST_CLIENT,
      username,
      password,
      scope: 'openid',
    });
  return {
    username,
    accessToken: async () => (await tokens()).access_token,
    idToken: async () => (await tokens()).id_token,
  };
}

/** Keycloak admin REST call against the dev realm (tests only). */
export async function keycloakAdmin(method, path, body) {
  const res = await fetch(`${KEYCLOAK_URL}/admin/realms/${REALM}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${await adminToken()}`,
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
