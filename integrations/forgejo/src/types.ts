/** Minimal typed subset of the Forgejo v1 API used by the platform. */
export interface FgUser {
  id: number;
  login: string;
  full_name?: string;
}

export interface FgOrg {
  id: number;
  name: string;
  username?: string;
}

export interface FgRepo {
  id: number;
  name: string;
  full_name: string;
  owner: FgUser;
  private: boolean;
  archived: boolean;
  default_branch: string;
  empty: boolean;
  fork: boolean;
  /** Repository size in KiB (Forgejo). */
  size?: number;
}

export interface FgAccessToken {
  id: number;
  name: string;
  sha1: string;
  scopes: string[];
}

export interface FgCommitUser {
  name: string;
  email: string;
  date: string;
}

export interface FgBranch {
  name: string;
  protected: boolean;
  commit: { id: string; message: string; timestamp: string };
}

export interface FgCommit {
  sha: string;
  commit: { message: string; author: FgCommitUser; committer: FgCommitUser };
  author: FgUser | null;
  parents: { sha: string }[];
}

export interface FgContentEntry {
  name: string;
  path: string;
  sha: string;
  type: 'file' | 'dir' | 'symlink' | 'submodule';
  size: number;
  last_commit_sha?: string | null;
  last_commit_when?: string | null;
  /** Base64 content; only for single-file responses. */
  content?: string | null;
  encoding?: string | null;
}

export interface FgCommitDetail extends FgCommit {
  stats?: { total: number; additions: number; deletions: number };
  files?: { filename: string; status: string; additions?: number; deletions?: number }[];
}

export interface FgBranchProtection {
  rule_name: string;
  branch_name?: string;
  enable_push: boolean;
  required_approvals: number;
  block_on_rejected_reviews: boolean;
  dismiss_stale_approvals: boolean;
  block_on_outdated_branch?: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface FgPullRequest {
  id: number;
  number: number;
  title: string;
  body: string;
  state: 'open' | 'closed';
  user: FgUser;
  head: { ref: string; sha: string; repo_id?: number; repo?: { full_name: string } | null };
  base: { ref: string; sha: string };
  mergeable: boolean;
  merged: boolean;
  merged_at: string | null;
  merged_by: FgUser | null;
  merge_commit_sha: string | null;
  created_at: string;
  updated_at: string;
}

export interface FgChangedFile {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  changes: number;
  previous_filename?: string;
}

export interface FgReviewComment {
  id: number;
  body: string;
  path: string;
  position?: number;
  original_position?: number;
  user: FgUser;
  created_at: string;
}

export interface FgReview {
  id: number;
  body: string;
  state: string;
  user: FgUser;
  commit_id: string;
  stale: boolean;
  submitted_at: string;
  comments_count: number;
}

export interface FgIssue {
  id: number;
  number: number;
  title: string;
  body: string;
  state: 'open' | 'closed';
  user: FgUser;
  comments: number;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  pull_request?: unknown;
}

export interface FgComment {
  id: number;
  body: string;
  user: FgUser;
  created_at: string;
  updated_at: string;
}

export interface FgPublicKey {
  id: number;
  key: string;
  title: string;
  fingerprint: string;
}

export interface FgHook {
  id: number;
}

export type FgCollaboratorPermission = 'read' | 'write' | 'admin';

export interface FgLabel {
  id: number;
  name: string;
  color: string;
  description: string;
  exclusive?: boolean;
  is_archived?: boolean;
}

export interface FgMilestone {
  id: number;
  title: string;
  description: string;
  state: 'open' | 'closed';
  open_issues: number;
  closed_issues: number;
  due_on: string | null;
  created_at: string;
  closed_at: string | null;
}

export interface FgTag {
  name: string;
  message: string;
  id: string;
  commit: { sha: string; created?: string };
}

export interface FgRelease {
  id: number;
  tag_name: string;
  target_commitish: string;
  name: string;
  body: string;
  draft: boolean;
  prerelease: boolean;
  created_at: string;
  published_at: string | null;
  author: FgUser;
}

export interface FgWikiPageMeta {
  title: string;
  sub_url: string;
  last_commit?: { sha: string; author?: { name: string; date: string } };
}

export interface FgWikiPage extends FgWikiPageMeta {
  content_base64: string;
}

export interface FgWatchInfo {
  subscribed: boolean;
  ignored: boolean;
}

export interface FgNotificationThread {
  id: number;
  unread: boolean;
  pinned: boolean;
  updated_at: string;
  repository: { id: number; name: string; full_name: string; owner: FgUser } | null;
  subject: { title: string; type: string; state: string; url?: string; html_url?: string };
}
