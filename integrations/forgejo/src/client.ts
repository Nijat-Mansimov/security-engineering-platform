import { ForgejoApiError, ForgejoUnavailableError } from './errors';
import type {
  FgAccessToken,
  FgBranch,
  FgBranchProtection,
  FgChangedFile,
  FgCollaboratorPermission,
  FgComment,
  FgCommit,
  FgCommitDetail,
  FgContentEntry,
  FgHook,
  FgIssue,
  FgLabel,
  FgMilestone,
  FgNotificationThread,
  FgRelease,
  FgTag,
  FgWatchInfo,
  FgWikiPage,
  FgWikiPageMeta,
  FgOrg,
  FgPublicKey,
  FgPullRequest,
  FgRepo,
  FgReview,
  FgReviewComment,
  FgUser,
} from './types';

/** How a request authenticates against Forgejo. */
export type ForgejoAuth =
  | { kind: 'admin' }
  | { kind: 'user'; token: string }
  | { kind: 'basic'; username: string; password: string };

export interface ForgejoAdminCredentials {
  username: string;
  /** Prefer a scoped admin token in production; basic auth is accepted for local development. */
  token?: string;
  password?: string;
}

export interface ForgejoClientOptions {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface Paged<T> {
  items: T[];
  total: number | null;
}

type Query = Record<string, string | number | boolean | undefined>;

const seg = (value: string) => encodeURIComponent(value);
const repoPath = (owner: string, repo: string) => `/repos/${seg(owner)}/${seg(repo)}`;

/**
 * Typed client for the subset of the Forgejo v1 REST API the platform uses
 * (ADR-0012). Administrative operations run as the platform service account;
 * user-facing operations (pull requests, reviews, issues, branches) run with
 * the acting user's own Forgejo token so Forgejo enforces its permissions and
 * attributes actions correctly.
 */
export class ForgejoClient {
  private readonly apiBase: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(
    readonly baseUrl: string,
    private readonly admin: ForgejoAdminCredentials,
    options: ForgejoClientOptions = {},
  ) {
    this.apiBase = `${baseUrl.replace(/\/$/, '')}/api/v1`;
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.fetchImpl = options.fetchImpl ?? fetch;
    if (!admin.token && !admin.password) throw new Error('Forgejo admin credentials missing');
  }

  // ---------------------------------------------------------------- core

  private authHeader(auth: ForgejoAuth): string {
    switch (auth.kind) {
      case 'admin':
        return this.admin.token
          ? `token ${this.admin.token}`
          : `Basic ${Buffer.from(`${this.admin.username}:${this.admin.password ?? ''}`).toString('base64')}`;
      case 'user':
        return `token ${auth.token}`;
      case 'basic':
        return `Basic ${Buffer.from(`${auth.username}:${auth.password}`).toString('base64')}`;
    }
  }

  private async request<T>(
    method: string,
    path: string,
    auth: ForgejoAuth,
    options: { body?: unknown; query?: Query } = {},
  ): Promise<{ data: T; headers: Headers }> {
    const url = new URL(`${this.apiBase}${path}`);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method,
        headers: {
          authorization: this.authHeader(auth),
          accept: 'application/json',
          ...(options.body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal: AbortSignal.timeout(this.timeoutMs),
        redirect: 'error',
      });
    } catch (error) {
      throw new ForgejoUnavailableError(method, path, error);
    }
    const text = await response.text();
    if (!response.ok) {
      let message: string | null = null;
      try {
        const parsed = JSON.parse(text) as { message?: unknown };
        if (typeof parsed.message === 'string') message = parsed.message.slice(0, 200);
      } catch {
        message = null;
      }
      throw new ForgejoApiError(response.status, method, path, message);
    }
    return { data: (text ? JSON.parse(text) : undefined) as T, headers: response.headers };
  }

  /** Raw text response (diffs), capped at maxBytes. */
  private async requestText(
    path: string,
    auth: ForgejoAuth,
    maxBytes: number,
  ): Promise<{ text: string; truncated: boolean }> {
    const url = `${this.apiBase}${path}`;
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: 'GET',
        headers: { authorization: this.authHeader(auth), accept: 'text/plain' },
        signal: AbortSignal.timeout(this.timeoutMs),
        redirect: 'error',
      });
    } catch (error) {
      throw new ForgejoUnavailableError('GET', path, error);
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new ForgejoApiError(response.status, 'GET', path, null);
    }
    const buffer = Buffer.from(await response.arrayBuffer());
    const truncated = buffer.length > maxBytes;
    return { text: buffer.subarray(0, maxBytes).toString('utf8'), truncated };
  }

  private async paged<T>(path: string, auth: ForgejoAuth, query: Query): Promise<Paged<T>> {
    const { data, headers } = await this.request<T[]>('GET', path, auth, { query });
    const total = headers.get('x-total-count');
    return { items: data ?? [], total: total !== null ? Number(total) : null };
  }

  private async all<T>(path: string, auth: ForgejoAuth): Promise<T[]> {
    const items: T[] = [];
    for (let page = 1; page <= 100; page += 1) {
      const { data } = await this.request<T[]>('GET', path, auth, { query: { page, limit: 50 } });
      items.push(...(data ?? []));
      if (!data || data.length < 50) break;
    }
    return items;
  }

  // ------------------------------------------------------- instance / users

  async version(): Promise<string> {
    return (await this.request<{ version: string }>('GET', '/version', { kind: 'admin' })).data
      .version;
  }

  async getUser(username: string): Promise<FgUser | null> {
    try {
      return (await this.request<FgUser>('GET', `/users/${seg(username)}`, { kind: 'admin' })).data;
    } catch (error) {
      if (error instanceof ForgejoApiError && error.status === 404) return null;
      throw error;
    }
  }

  async createUser(username: string, email: string, password: string): Promise<FgUser> {
    return (
      await this.request<FgUser>(
        'POST',
        '/admin/users',
        { kind: 'admin' },
        {
          body: {
            username,
            email,
            password,
            must_change_password: false,
            visibility: 'private',
            send_notify: false,
          },
        },
      )
    ).data;
  }

  async setUserPassword(username: string, password: string): Promise<void> {
    await this.request(
      'PATCH',
      `/admin/users/${seg(username)}`,
      { kind: 'admin' },
      {
        body: { password, must_change_password: false },
      },
    );
  }

  /** Creating tokens requires basic auth as the user themselves. */
  async createUserToken(
    username: string,
    password: string,
    name: string,
    scopes: string[],
  ): Promise<FgAccessToken> {
    return (
      await this.request<FgAccessToken>(
        'POST',
        `/users/${seg(username)}/tokens`,
        { kind: 'basic', username, password },
        { body: { name, scopes } },
      )
    ).data;
  }

  async addUserKey(username: string, title: string, key: string): Promise<FgPublicKey> {
    return (
      await this.request<FgPublicKey>(
        'POST',
        `/admin/users/${seg(username)}/keys`,
        { kind: 'admin' },
        {
          body: { title, key, read_only: false },
        },
      )
    ).data;
  }

  async listUserTokens(username: string, password: string): Promise<FgAccessToken[]> {
    return (
      await this.request<FgAccessToken[]>('GET', `/users/${seg(username)}/tokens`, {
        kind: 'basic',
        username,
        password,
      })
    ).data;
  }

  /** Deleting tokens also requires basic auth as the user. */
  async deleteUserToken(username: string, password: string, tokenId: number): Promise<void> {
    try {
      await this.request('DELETE', `/users/${seg(username)}/tokens/${tokenId}`, {
        kind: 'basic',
        username,
        password,
      });
    } catch (error) {
      if (!(error instanceof ForgejoApiError && error.status === 404)) throw error;
    }
  }

  async deleteUserKey(username: string, keyId: number): Promise<void> {
    try {
      await this.request('DELETE', `/admin/users/${seg(username)}/keys/${keyId}`, {
        kind: 'admin',
      });
    } catch (error) {
      if (!(error instanceof ForgejoApiError && error.status === 404)) throw error;
    }
  }

  // ------------------------------------------------------------ orgs/repos

  async getOrg(name: string): Promise<FgOrg | null> {
    try {
      return (await this.request<FgOrg>('GET', `/orgs/${seg(name)}`, { kind: 'admin' })).data;
    } catch (error) {
      if (error instanceof ForgejoApiError && error.status === 404) return null;
      throw error;
    }
  }

  /** Organizations are owned by the platform service account; users are never org owners. */
  async createOrg(name: string): Promise<FgOrg> {
    return (
      await this.request<FgOrg>(
        'POST',
        '/orgs',
        { kind: 'admin' },
        {
          body: { username: name, visibility: 'public', repo_admin_change_team_access: false },
        },
      )
    ).data;
  }

  async createOrgHook(org: string, url: string, secret: string, events: string[]): Promise<FgHook> {
    return (
      await this.request<FgHook>(
        'POST',
        `/orgs/${seg(org)}/hooks`,
        { kind: 'admin' },
        {
          body: {
            type: 'forgejo',
            config: { url, content_type: 'json', secret },
            events,
            active: true,
          },
        },
      )
    ).data;
  }

  async createOrgRepo(
    org: string,
    input: {
      name: string;
      description?: string;
      private: boolean;
      autoInit: boolean;
      defaultBranch: string;
    },
  ): Promise<FgRepo> {
    return (
      await this.request<FgRepo>(
        'POST',
        `/orgs/${seg(org)}/repos`,
        { kind: 'admin' },
        {
          body: {
            name: input.name,
            description: input.description ?? '',
            private: input.private,
            auto_init: input.autoInit,
            default_branch: input.defaultBranch,
            ...(input.autoInit ? { readme: 'Default' } : {}),
          },
        },
      )
    ).data;
  }

  async getRepo(
    owner: string,
    repo: string,
    auth: ForgejoAuth = { kind: 'admin' },
  ): Promise<FgRepo> {
    return (await this.request<FgRepo>('GET', repoPath(owner, repo), auth)).data;
  }

  async editRepo(
    owner: string,
    repo: string,
    patch: {
      name?: string;
      description?: string;
      private?: boolean;
      archived?: boolean;
      default_branch?: string;
    },
  ): Promise<FgRepo> {
    return (
      await this.request<FgRepo>('PATCH', repoPath(owner, repo), { kind: 'admin' }, { body: patch })
    ).data;
  }

  async deleteRepo(owner: string, repo: string): Promise<void> {
    try {
      await this.request('DELETE', repoPath(owner, repo), { kind: 'admin' });
    } catch (error) {
      if (!(error instanceof ForgejoApiError && error.status === 404)) throw error;
    }
  }

  async forkRepo(owner: string, repo: string, targetOrg: string, name: string): Promise<FgRepo> {
    return (
      await this.request<FgRepo>(
        'POST',
        `${repoPath(owner, repo)}/forks`,
        { kind: 'admin' },
        {
          body: { organization: targetOrg, name },
        },
      )
    ).data;
  }

  // ---------------------------------------------------------- collaborators

  listCollaborators(owner: string, repo: string): Promise<FgUser[]> {
    return this.all<FgUser>(`${repoPath(owner, repo)}/collaborators`, { kind: 'admin' });
  }

  async putCollaborator(
    owner: string,
    repo: string,
    username: string,
    permission: FgCollaboratorPermission,
  ): Promise<void> {
    await this.request(
      'PUT',
      `${repoPath(owner, repo)}/collaborators/${seg(username)}`,
      { kind: 'admin' },
      {
        body: { permission },
      },
    );
  }

  async deleteCollaborator(owner: string, repo: string, username: string): Promise<void> {
    try {
      await this.request('DELETE', `${repoPath(owner, repo)}/collaborators/${seg(username)}`, {
        kind: 'admin',
      });
    } catch (error) {
      if (!(error instanceof ForgejoApiError && error.status === 404)) throw error;
    }
  }

  // ------------------------------------------------------ branch protection

  async listBranchProtections(owner: string, repo: string): Promise<FgBranchProtection[]> {
    return (
      await this.request<FgBranchProtection[]>(
        'GET',
        `${repoPath(owner, repo)}/branch_protections`,
        { kind: 'admin' },
      )
    ).data;
  }

  async createBranchProtection(
    owner: string,
    repo: string,
    rule: FgBranchProtection,
  ): Promise<FgBranchProtection> {
    return (
      await this.request<FgBranchProtection>(
        'POST',
        `${repoPath(owner, repo)}/branch_protections`,
        { kind: 'admin' },
        {
          body: rule,
        },
      )
    ).data;
  }

  async editBranchProtection(
    owner: string,
    repo: string,
    ruleName: string,
    rule: Partial<FgBranchProtection>,
  ): Promise<FgBranchProtection> {
    return (
      await this.request<FgBranchProtection>(
        'PATCH',
        `${repoPath(owner, repo)}/branch_protections/${seg(ruleName)}`,
        { kind: 'admin' },
        { body: rule },
      )
    ).data;
  }

  async deleteBranchProtection(owner: string, repo: string, ruleName: string): Promise<void> {
    await this.request('DELETE', `${repoPath(owner, repo)}/branch_protections/${seg(ruleName)}`, {
      kind: 'admin',
    });
  }

  // ------------------------------------------------- branches and commits

  listBranches(auth: ForgejoAuth, owner: string, repo: string, page: number, limit: number) {
    return this.paged<FgBranch>(`${repoPath(owner, repo)}/branches`, auth, { page, limit });
  }

  async createBranch(
    auth: ForgejoAuth,
    owner: string,
    repo: string,
    name: string,
    from: string,
  ): Promise<FgBranch> {
    return (
      await this.request<FgBranch>('POST', `${repoPath(owner, repo)}/branches`, auth, {
        body: { new_branch_name: name, old_ref_name: from },
      })
    ).data;
  }

  async deleteBranch(auth: ForgejoAuth, owner: string, repo: string, name: string): Promise<void> {
    await this.request('DELETE', `${repoPath(owner, repo)}/branches/${seg(name)}`, auth);
  }

  listCommits(
    auth: ForgejoAuth,
    owner: string,
    repo: string,
    ref: string | undefined,
    page: number,
    limit: number,
    path?: string,
  ) {
    return this.paged<FgCommit>(`${repoPath(owner, repo)}/commits`, auth, {
      sha: ref,
      path,
      page,
      limit,
      stat: false,
      verification: false,
      files: false,
    });
  }

  // --------------------------------------------------------- pull requests

  listPulls(
    auth: ForgejoAuth,
    owner: string,
    repo: string,
    state: string,
    page: number,
    limit: number,
  ) {
    return this.paged<FgPullRequest>(`${repoPath(owner, repo)}/pulls`, auth, {
      state,
      page,
      limit,
    });
  }

  async createPull(
    auth: ForgejoAuth,
    owner: string,
    repo: string,
    input: { head: string; base: string; title: string; body?: string },
  ): Promise<FgPullRequest> {
    return (
      await this.request<FgPullRequest>('POST', `${repoPath(owner, repo)}/pulls`, auth, {
        body: input,
      })
    ).data;
  }

  async getPull(
    auth: ForgejoAuth,
    owner: string,
    repo: string,
    index: number,
  ): Promise<FgPullRequest> {
    return (
      await this.request<FgPullRequest>('GET', `${repoPath(owner, repo)}/pulls/${index}`, auth)
    ).data;
  }

  async editPull(
    auth: ForgejoAuth,
    owner: string,
    repo: string,
    index: number,
    patch: { title?: string; body?: string; state?: 'open' | 'closed' },
  ): Promise<FgPullRequest> {
    return (
      await this.request<FgPullRequest>('PATCH', `${repoPath(owner, repo)}/pulls/${index}`, auth, {
        body: patch,
      })
    ).data;
  }

  async mergePull(
    auth: ForgejoAuth,
    owner: string,
    repo: string,
    index: number,
    method: 'merge' | 'squash' | 'rebase',
    message?: string,
  ): Promise<void> {
    await this.request('POST', `${repoPath(owner, repo)}/pulls/${index}/merge`, auth, {
      body: { Do: method, ...(message ? { merge_message_field: message } : {}) },
    });
  }

  listPullFiles(
    auth: ForgejoAuth,
    owner: string,
    repo: string,
    index: number,
    page: number,
    limit: number,
  ) {
    return this.paged<FgChangedFile>(`${repoPath(owner, repo)}/pulls/${index}/files`, auth, {
      page,
      limit,
    });
  }

  async listReviews(
    auth: ForgejoAuth,
    owner: string,
    repo: string,
    index: number,
  ): Promise<FgReview[]> {
    return this.all<FgReview>(`${repoPath(owner, repo)}/pulls/${index}/reviews`, auth);
  }

  async listReviewComments(
    auth: ForgejoAuth,
    owner: string,
    repo: string,
    index: number,
    reviewId: number,
  ): Promise<FgReviewComment[]> {
    return (
      await this.request<FgReviewComment[]>(
        'GET',
        `${repoPath(owner, repo)}/pulls/${index}/reviews/${reviewId}/comments`,
        auth,
      )
    ).data;
  }

  async createReview(
    auth: ForgejoAuth,
    owner: string,
    repo: string,
    index: number,
    input: {
      event: 'APPROVED' | 'REQUEST_CHANGES' | 'COMMENT';
      body?: string;
      comments?: { path: string; body: string; new_position?: number; old_position?: number }[];
    },
  ): Promise<FgReview> {
    return (
      await this.request<FgReview>(
        'POST',
        `${repoPath(owner, repo)}/pulls/${index}/reviews`,
        auth,
        { body: input },
      )
    ).data;
  }

  // ---------------------------------------------------------------- issues

  listIssues(
    auth: ForgejoAuth,
    owner: string,
    repo: string,
    state: string,
    page: number,
    limit: number,
  ) {
    return this.paged<FgIssue>(`${repoPath(owner, repo)}/issues`, auth, {
      state,
      type: 'issues',
      page,
      limit,
    });
  }

  async createIssue(
    auth: ForgejoAuth,
    owner: string,
    repo: string,
    input: { title: string; body?: string },
  ): Promise<FgIssue> {
    return (
      await this.request<FgIssue>('POST', `${repoPath(owner, repo)}/issues`, auth, { body: input })
    ).data;
  }

  async getIssue(auth: ForgejoAuth, owner: string, repo: string, index: number): Promise<FgIssue> {
    return (await this.request<FgIssue>('GET', `${repoPath(owner, repo)}/issues/${index}`, auth))
      .data;
  }

  async editIssue(
    auth: ForgejoAuth,
    owner: string,
    repo: string,
    index: number,
    patch: { title?: string; body?: string; state?: 'open' | 'closed'; milestone?: number },
  ): Promise<FgIssue> {
    return (
      await this.request<FgIssue>('PATCH', `${repoPath(owner, repo)}/issues/${index}`, auth, {
        body: patch,
      })
    ).data;
  }

  listComments(
    auth: ForgejoAuth,
    owner: string,
    repo: string,
    index: number,
  ): Promise<FgComment[]> {
    return this.all<FgComment>(`${repoPath(owner, repo)}/issues/${index}/comments`, auth);
  }

  async createComment(
    auth: ForgejoAuth,
    owner: string,
    repo: string,
    index: number,
    body: string,
  ): Promise<FgComment> {
    return (
      await this.request<FgComment>(
        'POST',
        `${repoPath(owner, repo)}/issues/${index}/comments`,
        auth,
        { body: { body } },
      )
    ).data;
  }

  // ------------------------------------------------- organization / transfer

  async renameOrg(name: string, newName: string): Promise<void> {
    await this.request(
      'POST',
      `/orgs/${seg(name)}/rename`,
      { kind: 'admin' },
      { body: { new_name: newName } },
    );
  }

  /** Admin transfers take effect immediately (no acceptance step). */
  async transferRepo(owner: string, repo: string, newOwner: string): Promise<FgRepo> {
    return (
      await this.request<FgRepo>(
        'POST',
        `${repoPath(owner, repo)}/transfer`,
        { kind: 'admin' },
        {
          body: { new_owner: newOwner },
        },
      )
    ).data;
  }

  // -------------------------------------------------------- labels/milestones

  listLabels(auth: ForgejoAuth, owner: string, repo: string): Promise<FgLabel[]> {
    return this.all<FgLabel>(`${repoPath(owner, repo)}/labels`, auth);
  }

  async createLabel(
    auth: ForgejoAuth,
    owner: string,
    repo: string,
    input: { name: string; color: string; description?: string; exclusive?: boolean },
  ): Promise<FgLabel> {
    return (
      await this.request<FgLabel>('POST', `${repoPath(owner, repo)}/labels`, auth, { body: input })
    ).data;
  }

  async editLabel(
    auth: ForgejoAuth,
    owner: string,
    repo: string,
    id: number,
    patch: { name?: string; color?: string; description?: string },
  ): Promise<FgLabel> {
    return (
      await this.request<FgLabel>('PATCH', `${repoPath(owner, repo)}/labels/${id}`, auth, {
        body: patch,
      })
    ).data;
  }

  async deleteLabel(auth: ForgejoAuth, owner: string, repo: string, id: number): Promise<void> {
    await this.request('DELETE', `${repoPath(owner, repo)}/labels/${id}`, auth);
  }

  async replaceIssueLabels(
    auth: ForgejoAuth,
    owner: string,
    repo: string,
    index: number,
    labelIds: number[],
  ): Promise<FgLabel[]> {
    return (
      await this.request<FgLabel[]>(
        'PUT',
        `${repoPath(owner, repo)}/issues/${index}/labels`,
        auth,
        {
          body: { labels: labelIds },
        },
      )
    ).data;
  }

  listMilestones(
    auth: ForgejoAuth,
    owner: string,
    repo: string,
    state: string,
  ): Promise<FgMilestone[]> {
    return this.all<FgMilestone>(
      `${repoPath(owner, repo)}/milestones?state=${encodeURIComponent(state)}`,
      auth,
    );
  }

  async createMilestone(
    auth: ForgejoAuth,
    owner: string,
    repo: string,
    input: { title: string; description?: string; due_on?: string },
  ): Promise<FgMilestone> {
    return (
      await this.request<FgMilestone>('POST', `${repoPath(owner, repo)}/milestones`, auth, {
        body: input,
      })
    ).data;
  }

  async editMilestone(
    auth: ForgejoAuth,
    owner: string,
    repo: string,
    id: number,
    patch: {
      title?: string;
      description?: string;
      due_on?: string | null;
      state?: 'open' | 'closed';
    },
  ): Promise<FgMilestone> {
    return (
      await this.request<FgMilestone>('PATCH', `${repoPath(owner, repo)}/milestones/${id}`, auth, {
        body: patch,
      })
    ).data;
  }

  async deleteMilestone(auth: ForgejoAuth, owner: string, repo: string, id: number): Promise<void> {
    await this.request('DELETE', `${repoPath(owner, repo)}/milestones/${id}`, auth);
  }

  // ------------------------------------------------------- tags / releases

  listTags(auth: ForgejoAuth, owner: string, repo: string, page: number, limit: number) {
    return this.paged<FgTag>(`${repoPath(owner, repo)}/tags`, auth, { page, limit });
  }

  async createTag(
    auth: ForgejoAuth,
    owner: string,
    repo: string,
    input: { tag_name: string; target: string; message?: string },
  ): Promise<FgTag> {
    return (
      await this.request<FgTag>('POST', `${repoPath(owner, repo)}/tags`, auth, { body: input })
    ).data;
  }

  async deleteTag(auth: ForgejoAuth, owner: string, repo: string, name: string): Promise<void> {
    await this.request('DELETE', `${repoPath(owner, repo)}/tags/${seg(name)}`, auth);
  }

  listReleases(auth: ForgejoAuth, owner: string, repo: string, page: number, limit: number) {
    return this.paged<FgRelease>(`${repoPath(owner, repo)}/releases`, auth, { page, limit });
  }

  async getRelease(auth: ForgejoAuth, owner: string, repo: string, id: number): Promise<FgRelease> {
    return (await this.request<FgRelease>('GET', `${repoPath(owner, repo)}/releases/${id}`, auth))
      .data;
  }

  async createRelease(
    auth: ForgejoAuth,
    owner: string,
    repo: string,
    input: {
      tag_name: string;
      target_commitish?: string;
      name?: string;
      body?: string;
      draft?: boolean;
      prerelease?: boolean;
    },
  ): Promise<FgRelease> {
    return (
      await this.request<FgRelease>('POST', `${repoPath(owner, repo)}/releases`, auth, {
        body: input,
      })
    ).data;
  }

  async editRelease(
    auth: ForgejoAuth,
    owner: string,
    repo: string,
    id: number,
    patch: { name?: string; body?: string; draft?: boolean; prerelease?: boolean },
  ): Promise<FgRelease> {
    return (
      await this.request<FgRelease>('PATCH', `${repoPath(owner, repo)}/releases/${id}`, auth, {
        body: patch,
      })
    ).data;
  }

  async deleteRelease(auth: ForgejoAuth, owner: string, repo: string, id: number): Promise<void> {
    await this.request('DELETE', `${repoPath(owner, repo)}/releases/${id}`, auth);
  }

  // ------------------------------------------------------------------ wiki

  listWikiPages(auth: ForgejoAuth, owner: string, repo: string): Promise<FgWikiPageMeta[]> {
    return this.all<FgWikiPageMeta>(`${repoPath(owner, repo)}/wiki/pages`, auth);
  }

  async getWikiPage(
    auth: ForgejoAuth,
    owner: string,
    repo: string,
    page: string,
  ): Promise<FgWikiPage> {
    return (
      await this.request<FgWikiPage>('GET', `${repoPath(owner, repo)}/wiki/page/${seg(page)}`, auth)
    ).data;
  }

  async createWikiPage(
    auth: ForgejoAuth,
    owner: string,
    repo: string,
    input: { title: string; content: string; message?: string },
  ): Promise<FgWikiPage> {
    return (
      await this.request<FgWikiPage>('POST', `${repoPath(owner, repo)}/wiki/new`, auth, {
        body: {
          title: input.title,
          content_base64: Buffer.from(input.content, 'utf8').toString('base64'),
          message: input.message,
        },
      })
    ).data;
  }

  async editWikiPage(
    auth: ForgejoAuth,
    owner: string,
    repo: string,
    page: string,
    input: { title?: string; content: string; message?: string },
  ): Promise<FgWikiPage> {
    return (
      await this.request<FgWikiPage>(
        'PATCH',
        `${repoPath(owner, repo)}/wiki/page/${seg(page)}`,
        auth,
        {
          body: {
            ...(input.title ? { title: input.title } : {}),
            content_base64: Buffer.from(input.content, 'utf8').toString('base64'),
            message: input.message,
          },
        },
      )
    ).data;
  }

  async deleteWikiPage(
    auth: ForgejoAuth,
    owner: string,
    repo: string,
    page: string,
  ): Promise<void> {
    await this.request('DELETE', `${repoPath(owner, repo)}/wiki/page/${seg(page)}`, auth);
  }

  // ------------------------------------------------- stars / watch / inbox

  async star(auth: ForgejoAuth, owner: string, repo: string): Promise<void> {
    await this.request('PUT', `/user/starred/${seg(owner)}/${seg(repo)}`, auth);
  }

  async unstar(auth: ForgejoAuth, owner: string, repo: string): Promise<void> {
    await this.request('DELETE', `/user/starred/${seg(owner)}/${seg(repo)}`, auth);
  }

  async isStarred(auth: ForgejoAuth, owner: string, repo: string): Promise<boolean> {
    try {
      await this.request('GET', `/user/starred/${seg(owner)}/${seg(repo)}`, auth);
      return true;
    } catch (error) {
      if (error instanceof ForgejoApiError && error.status === 404) return false;
      throw error;
    }
  }

  listStargazers(owner: string, repo: string, page: number, limit: number) {
    return this.paged<FgUser>(
      `${repoPath(owner, repo)}/stargazers`,
      { kind: 'admin' },
      { page, limit },
    );
  }

  async getSubscription(auth: ForgejoAuth, owner: string, repo: string): Promise<FgWatchInfo> {
    try {
      return (await this.request<FgWatchInfo>('GET', `${repoPath(owner, repo)}/subscription`, auth))
        .data;
    } catch (error) {
      if (error instanceof ForgejoApiError && error.status === 404)
        return { subscribed: false, ignored: false };
      throw error;
    }
  }

  async subscribe(auth: ForgejoAuth, owner: string, repo: string): Promise<FgWatchInfo> {
    return (await this.request<FgWatchInfo>('PUT', `${repoPath(owner, repo)}/subscription`, auth))
      .data;
  }

  async unsubscribe(auth: ForgejoAuth, owner: string, repo: string): Promise<void> {
    await this.request('DELETE', `${repoPath(owner, repo)}/subscription`, auth);
  }

  listWatchers(owner: string, repo: string, page: number, limit: number) {
    return this.paged<FgUser>(
      `${repoPath(owner, repo)}/subscribers`,
      { kind: 'admin' },
      { page, limit },
    );
  }

  listNotifications(auth: ForgejoAuth, all: boolean, page: number, limit: number) {
    return this.paged<FgNotificationThread>('/notifications', auth, { all, page, limit });
  }

  async markNotificationRead(auth: ForgejoAuth, id: number): Promise<void> {
    await this.request('PATCH', `/notifications/threads/${id}`, auth, {
      query: { 'to-status': 'read' },
    });
  }

  async markAllNotificationsRead(auth: ForgejoAuth): Promise<void> {
    await this.request('PUT', '/notifications', auth, { query: { 'to-status': 'read' } });
  }

  // ------------------------------------------------------------ git data

  async getBranchHead(owner: string, repo: string, branch: string): Promise<string | null> {
    try {
      const { data } = await this.request<{ commit: { id: string } }>(
        'GET',
        `${repoPath(owner, repo)}/branches/${seg(branch)}`,
        { kind: 'admin' },
      );
      return data.commit.id;
    } catch (error) {
      if (error instanceof ForgejoApiError && error.status === 404) return null;
      throw error;
    }
  }

  /** Full recursive tree listing (paginated by Forgejo). */
  async getTree(
    owner: string,
    repo: string,
    sha: string,
    maxEntries = 50_000,
  ): Promise<{
    entries: { path: string; type: string; sha: string; size: number }[];
    truncated: boolean;
  }> {
    const entries: { path: string; type: string; sha: string; size: number }[] = [];
    let truncated = false;
    for (let page = 1; page <= 100; page += 1) {
      const { data } = await this.request<{
        tree: { path: string; type: string; sha: string; size: number }[];
        truncated: boolean;
        total_count: number;
      }>(
        'GET',
        `${repoPath(owner, repo)}/git/trees/${seg(sha)}`,
        { kind: 'admin' },
        {
          query: { recursive: true, page, per_page: 1000 },
        },
      );
      entries.push(...(data.tree ?? []));
      if (entries.length >= maxEntries) {
        truncated = true;
        break;
      }
      if (!data.tree?.length || entries.length >= data.total_count) break;
    }
    return { entries, truncated };
  }

  /** Directory listing (array) or a single file with base64 content (object). */
  async getContents(
    owner: string,
    repo: string,
    path: string,
    ref: string,
  ): Promise<FgContentEntry[] | FgContentEntry> {
    const encoded = path ? `/${path.split('/').map(seg).join('/')}` : '';
    const { data } = await this.request<FgContentEntry[] | FgContentEntry>(
      'GET',
      `${repoPath(owner, repo)}/contents${encoded}`,
      { kind: 'admin' },
      { query: { ref } },
    );
    return data;
  }

  /**
   * One commit that creates or updates several files (ChangeFiles API).
   * Runs as the acting user so branch protection and permissions apply.
   */
  async changeFiles(
    auth: ForgejoAuth,
    owner: string,
    repo: string,
    input: {
      branch: string;
      new_branch?: string;
      message: string;
      files: {
        operation: 'create' | 'update' | 'delete';
        path: string;
        content?: string;
        sha?: string;
        from_path?: string;
      }[];
    },
  ): Promise<{ commit: { sha: string } }> {
    return (
      await this.request<{ commit: { sha: string } }>(
        'POST',
        `${repoPath(owner, repo)}/contents`,
        auth,
        { body: input },
      )
    ).data;
  }

  async getCommit(
    owner: string,
    repo: string,
    sha: string,
    details = true,
  ): Promise<FgCommitDetail> {
    const { data } = await this.request<FgCommitDetail>(
      'GET',
      `${repoPath(owner, repo)}/git/commits/${seg(sha)}`,
      { kind: 'admin' },
      { query: { stat: details, files: details, verification: false } },
    );
    return data;
  }

  getCommitDiff(owner: string, repo: string, sha: string, maxBytes: number) {
    return this.requestText(
      `${repoPath(owner, repo)}/git/commits/${seg(sha)}.diff`,
      { kind: 'admin' },
      maxBytes,
    );
  }

  getPullDiff(owner: string, repo: string, index: number, maxBytes: number) {
    return this.requestText(
      `${repoPath(owner, repo)}/pulls/${index}.diff`,
      { kind: 'admin' },
      maxBytes,
    );
  }

  async getBlob(owner: string, repo: string, sha: string): Promise<string> {
    const { data } = await this.request<{ content: string; encoding: string }>(
      'GET',
      `${repoPath(owner, repo)}/git/blobs/${seg(sha)}`,
      { kind: 'admin' },
    );
    return data.encoding === 'base64'
      ? Buffer.from(data.content, 'base64').toString('utf8')
      : data.content;
  }
}
