import type { RuleFileSource } from '@sep/detection';
import type { ForgejoClient } from './client';

/** Exposes a Forgejo repository as a rule file source (service account, read-only). */
export function forgejoRuleFileSource(
  client: ForgejoClient,
  owner: string,
  repo: string,
): RuleFileSource {
  return {
    async listFiles(ref: string) {
      const commitSha = /^[0-9a-f]{40,64}$/.test(ref)
        ? ref
        : await client.getBranchHead(owner, repo, ref);
      if (!commitSha) return null;
      const tree = await client.getTree(owner, repo, commitSha);
      return {
        commitSha,
        truncated: tree.truncated,
        files: tree.entries
          .filter((e) => e.type === 'blob')
          .map((e) => ({ path: e.path, sha: e.sha, size: e.size })),
      };
    },
    readFile: (sha: string) => client.getBlob(owner, repo, sha),
  };
}
