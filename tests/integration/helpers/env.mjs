// Shared configuration for integration/isolation tests (set by scripts/smoke-test.sh).
export const API_URL = process.env.API_URL ?? 'http://127.0.0.1:13000';
export const CONVERTER_URL = process.env.CONVERTER_URL ?? 'http://127.0.0.1:18000';
export const KEYCLOAK_URL = process.env.KEYCLOAK_URL ?? 'http://localhost:18080';
export const KEYCLOAK_ADMIN_PASSWORD = process.env.KEYCLOAK_ADMIN_PASSWORD ?? '';
export const DIAGNOSTICS_TOKEN = process.env.DIAGNOSTICS_TOKEN ?? '';
export const DATABASE_URL = process.env.DATABASE_URL ?? '';
export const COMPOSE = (process.env.COMPOSE ?? 'docker compose').split(' ');
export const POSTGRES_DB = process.env.POSTGRES_DB ?? 'sep';
export const POSTGRES_SUPERUSER = process.env.POSTGRES_SUPERUSER ?? 'sep_admin';
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
