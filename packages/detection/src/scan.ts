import type { AttackCatalog } from './catalog';
import { isRuleFileCandidate, parseRuleFile, type ParseResult } from './parse';

/** Read-only view of a repository tree at a ref (implemented by the Git adapter). */
export interface RuleFileSource {
  /** Resolves the ref to a commit and lists blobs. `null` when the ref does not exist / repo is empty. */
  listFiles(ref: string): Promise<{
    commitSha: string;
    truncated: boolean;
    files: { path: string; sha: string; size: number }[];
  } | null>;
  readFile(sha: string): Promise<string>;
}

export interface ScannedFile {
  path: string;
  blobSha: string;
  /** `skipped` when the caller already knows this blob (unchanged). */
  result: ParseResult | 'skipped';
}

export interface ScanResult {
  commitSha: string | null;
  truncated: boolean;
  candidates: number;
  files: ScannedFile[];
}

/**
 * Finds and parses rule files at a ref. Non-rule YAML is reported as
 * `not-a-rule`; the caller decides what to persist. Bounded by `maxFiles`.
 */
export async function scanRuleFiles(
  source: RuleFileSource,
  ref: string,
  catalog: AttackCatalog,
  options: {
    maxFiles: number;
    skip?: (path: string, blobSha: string) => boolean;
    concurrency?: number;
  },
): Promise<ScanResult> {
  const listing = await source.listFiles(ref);
  if (!listing) return { commitSha: null, truncated: false, candidates: 0, files: [] };
  const candidates = listing.files.filter((f) => isRuleFileCandidate(f.path, f.size));
  const selected = candidates.slice(0, options.maxFiles);
  const files: ScannedFile[] = new Array(selected.length);
  let next = 0;
  const worker = async () => {
    while (next < selected.length) {
      const index = next++;
      const file = selected[index]!;
      if (options.skip?.(file.path, file.sha)) {
        files[index] = { path: file.path, blobSha: file.sha, result: 'skipped' };
        continue;
      }
      const content = await source.readFile(file.sha);
      files[index] = {
        path: file.path,
        blobSha: file.sha,
        result: parseRuleFile(content, catalog),
      };
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(options.concurrency ?? 6, selected.length) }, worker),
  );
  return {
    commitSha: listing.commitSha,
    truncated: listing.truncated || candidates.length > selected.length,
    candidates: candidates.length,
    files,
  };
}
