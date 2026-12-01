/**
 * Forgejo account names are derived from immutable platform user ids, so a
 * platform username change never requires a Forgejo rename, and Forgejo user
 * names can never collide with organization slugs (which cannot match this
 * pattern, see handles.ts).
 */
export const FORGEJO_USER_PATTERN = /^u-[0-9a-f]{32}$/;

export function forgejoUsernameFor(userId: string): string {
  const hex = userId.replace(/-/g, '').toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(hex)) throw new Error('invalid user id');
  return `u-${hex}`;
}

export function userIdFromForgejoUsername(login: string): string | null {
  if (!FORGEJO_USER_PATTERN.test(login)) return null;
  const h = login.slice(2);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function forgejoEmailFor(username: string): string {
  return `${username}@users.noreply.forgejo.internal`;
}
