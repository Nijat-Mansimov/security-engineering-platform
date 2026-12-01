/** Helpers for "Go to file" and web commits. */

export interface FileMatch {
  path: string;
  /** Indexes of matched characters (for highlighting). */
  positions: number[];
  score: number;
}

/**
 * Subsequence match like GitHub's file finder: every query character must
 * appear in order. Matches in the file name, consecutive runs and segment
 * starts rank higher; shorter paths win ties.
 */
export function fuzzyMatch(path: string, query: string): FileMatch | null {
  const q = query.replace(/\s+/g, '').toLowerCase();
  if (!q) return { path, positions: [], score: 0 };
  const lower = path.toLowerCase();
  const nameStart = path.lastIndexOf('/') + 1;
  const range = (start: number) => Array.from({ length: q.length }, (_, k) => start + k);
  // 1. Exact substring, preferably inside the file name.
  const inName = lower.indexOf(q, nameStart);
  if (inName >= 0) return { path, positions: range(inName), score: 100 - path.length / 100 };
  const anywhere = lower.indexOf(q);
  if (anywhere >= 0) return { path, positions: range(anywhere), score: 60 - path.length / 100 };
  // 2. Subsequence inside the file name, then across the whole path.
  for (const [from, bonus] of [
    [nameStart, 20],
    [0, 0],
  ] as const) {
    const positions: number[] = [];
    let score = bonus;
    let at = from;
    for (const ch of q) {
      const i = lower.indexOf(ch, at);
      if (i < 0) break;
      const prev = positions[positions.length - 1];
      if (prev !== undefined && i === prev + 1) score += 3;
      if (i === 0 || '/._-'.includes(path[i - 1] ?? '')) score += 2;
      positions.push(i);
      at = i + 1;
    }
    if (positions.length === q.length) return { path, positions, score: score - path.length / 100 };
  }
  return null;
}

export function findFiles(paths: string[], query: string, limit = 50): FileMatch[] {
  const out: FileMatch[] = [];
  for (const p of paths) {
    const m = fuzzyMatch(p, query);
    if (m) out.push(m);
  }
  return out.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path)).slice(0, limit);
}

/** Base64 of raw bytes (chunked: large files would overflow String.fromCharCode). */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

export const textToBase64 = (text: string) => bytesToBase64(new TextEncoder().encode(text));

/** Joins a directory and a typed path; rejects '..' and absolute paths. */
export function joinRepoPath(dir: string, name: string): string | null {
  const parts = [...dir.split('/'), ...name.split('/')].filter(Boolean);
  if (parts.some((p) => p === '.' || p === '..') || name.startsWith('/')) return null;
  return parts.join('/');
}

/** Default branch name for "create a new branch", like GitHub's `user-patch-1`. */
export function patchBranchName(username: string, existing: string[]): string {
  const base = `${username.replace(/[^A-Za-z0-9._-]/g, '-') || 'user'}-patch`;
  for (let i = 1; ; i += 1) {
    const name = `${base}-${i}`;
    if (!existing.includes(name)) return name;
  }
}
