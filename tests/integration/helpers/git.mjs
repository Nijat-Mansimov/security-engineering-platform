// Runs the real git CLI in an isolated environment (no global/system config,
// no credential helpers, no prompts) so tests never touch the developer's setup.
import { execFile } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

export function workspace() {
  const root = mkdtempSync(join(tmpdir(), 'sep-git-it-'));
  const home = join(root, 'home');
  mkdirSync(home);
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: '/bin/false',
    SSH_ASKPASS: '/bin/false',
    LC_ALL: 'C',
  };
  const git = async (args, { cwd = root, extraEnv = {} } = {}) => {
    try {
      const { stdout, stderr } = await run(
        'git',
        [
          '-c',
          'credential.helper=',
          '-c',
          'user.name=SEP Test',
          '-c',
          'user.email=test@example.test',
          ...args,
        ],
        { cwd, env: { ...env, ...extraEnv }, timeout: 60_000 },
      );
      return { ok: true, stdout, stderr };
    } catch (error) {
      return { ok: false, stdout: error.stdout ?? '', stderr: error.stderr ?? String(error) };
    }
  };
  const write = (repoDir, file, content) => {
    const path = join(repoDir, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  };
  return { root, git, write, path: (...p) => join(root, ...p) };
}

/** https://host/git/owner/repo.git -> https://user:token@host/git/owner/repo.git */
export function withCredentials(url, username, token) {
  const u = new URL(url);
  u.username = encodeURIComponent(username);
  u.password = encodeURIComponent(token);
  return u.toString();
}

export async function eventually(
  check,
  { timeoutMs = 20_000, intervalMs = 500, message = 'condition' } = {},
) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await check();
    if (last) return last;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`timed out waiting for ${message}`);
}
