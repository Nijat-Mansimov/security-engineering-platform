import { randomBytes } from 'node:crypto';

/** Usernames, workspace and organization slugs share this format (DB CHECK too). */
export const HANDLE_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/;
export const HANDLE_MAX_LENGTH = 39;

/** Handles that would collide with routes, product terms or impersonation targets. */
const RESERVED_HANDLES = new Set([
  // platform routes and product terms
  'about',
  'admin',
  'administrator',
  'api',
  'app',
  'auth',
  'billing',
  'blog',
  'dashboard',
  'docs',
  'enterprise',
  'explore',
  'git',
  'help',
  'login',
  'logout',
  'me',
  'new',
  'null',
  'oauth',
  'organizations',
  'orgs',
  'platform',
  'pricing',
  'root',
  'security',
  'sep',
  'sep-platform',
  'settings',
  'signup',
  'sso',
  'status',
  'support',
  'system',
  'teams',
  'tenants',
  'undefined',
  'users',
  'www',
  // names reserved by Forgejo (organization slugs become Forgejo organization names)
  'assets',
  'avatar',
  'avatars',
  'captcha',
  'commits',
  'debug',
  'error',
  'ghost',
  'install',
  'issues',
  'less',
  'manifest.json',
  'metrics',
  'milestones',
  'notifications',
  'org',
  'pulls',
  'raw',
  'repo',
  'robots.txt',
  'search',
  'serviceworker.js',
  'stars',
  'swagger.v1.json',
  'template',
  'user',
  'v2',
  'actions',
  'devtest',
]);

/** Forgejo user accounts are named u-<32 hex>; no handle may take that shape. */
const FORGEJO_USER_SHAPE = /^u-[0-9a-f]{32}$/;

/** Service-account users are named svc-<random> (ADR-0018). */
const SERVICE_ACCOUNT_SHAPE = /^svc-/;

export function isReservedHandle(handle: string): boolean {
  return (
    RESERVED_HANDLES.has(handle) ||
    FORGEJO_USER_SHAPE.test(handle) ||
    SERVICE_ACCOUNT_SHAPE.test(handle)
  );
}

export function isValidHandle(handle: string): boolean {
  return HANDLE_PATTERN.test(handle) && !isReservedHandle(handle);
}

/** Lower-cases and replaces anything outside [a-z0-9-] with '-', trims to 39. */
export function normalizeHandle(raw: string): string | null {
  const cleaned = raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '') // strip combining diacritics
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, HANDLE_MAX_LENGTH)
    .replace(/-+$/g, '');
  return cleaned.length > 0 && HANDLE_PATTERN.test(cleaned) ? cleaned : null;
}

/** Derives a username from IdP claims; never trusts them to be unique. */
export function baseUsername(claims: {
  preferredUsername: string | null;
  email: string | null;
}): string {
  const candidates = [
    claims.preferredUsername?.includes('@')
      ? claims.preferredUsername.split('@')[0]
      : claims.preferredUsername,
    claims.email?.split('@')[0],
  ];
  for (const candidate of candidates) {
    const handle = candidate ? normalizeHandle(candidate) : null;
    if (handle && !isReservedHandle(handle)) return handle;
  }
  return 'user';
}

export function withRandomSuffix(base: string): string {
  const suffix = randomBytes(3).toString('hex');
  return `${base.slice(0, HANDLE_MAX_LENGTH - suffix.length - 1).replace(/-+$/g, '')}-${suffix}`;
}
