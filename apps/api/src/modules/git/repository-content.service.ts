import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { ForgejoApiError } from '@sep/forgejo';
import { ErrorCode } from '@sep/shared-types';
import type { Repository } from '@sep/database';
import type { FgBranchProtection, FgContentEntry } from '@sep/forgejo';
import type {
  AuthenticatedPrincipal,
  AuthorizationContext,
  RequestMeta,
} from '../../common/auth/principal';
import { decodePageCursor, pageResult, type Page } from '../../common/pagination/pagination';
import { DatabaseService } from '../../infrastructure/database/database.service';
import { type AuditAction, AuditService } from '../audit/audit.service';
import { notAllowed } from '../tenancy/tenancy-rules';
import type {
  BlobDto,
  CommitFilesDto,
  CommittedFilesDto,
  FileListDto,
  FileListQueryDto,
  CommitDetailDto,
  ContentQueryDto,
  DiffDto,
  LastCommitDto,
  TreeDto,
  TreeEntryDto,
  BranchDto,
  BranchProtectionDto,
  BranchProtectionResponseDto,
  CommitDto,
  CommitsQueryDto,
  CreateBranchDto,
} from './dto/git.dto';
import { forgejoCall, toHttpError } from './forgejo-errors';
import { GitInfrastructureService, type GitInstanceHandle } from './git-infrastructure.service';
import { RepositoriesService } from './repositories.service';
import { UserDirectoryService } from './user-directory.service';
import type { PaginationQueryDto } from '../../common/pagination/pagination';

const toProtectionDto = (p: FgBranchProtection): BranchProtectionResponseDto => ({
  pattern: p.rule_name,
  requiredApprovals: p.required_approvals,
  allowDirectPush: p.enable_push,
  blockOnRejectedReviews: p.block_on_rejected_reviews,
  dismissStaleApprovals: p.dismiss_stale_approvals,
});

/** Text files above this size are not returned for display. */
export const BLOB_DISPLAY_LIMIT = 1024 * 1024;
/** Diffs are cut at this size. */
export const DIFF_LIMIT = 2 * 1024 * 1024;
/** "Go to file" lists at most this many paths. */
export const FILE_LIST_LIMIT = 20_000;
/** Decoded size of all files in one web commit. */
export const COMMIT_FILES_LIMIT = 10 * 1024 * 1024;
/** Last-commit lookups per directory listing. */
const LAST_COMMIT_LOOKUPS = 50;

const firstLine = (message: string) => message.split('\n')[0] ?? '';
/** Git's heuristic: a NUL byte in the first 8000 bytes means binary. */
export const isBinary = (bytes: Buffer) => bytes.subarray(0, 8000).includes(0);

/**
 * Branches, commits, file contents and branch protection. Reads use the service account
 * (platform authorization already passed); writes run as the acting user so
 * Forgejo applies branch protection and collaborator permissions too.
 */
@Injectable()
export class RepositoryContentService {
  constructor(
    private readonly db: DatabaseService,
    private readonly git: GitInfrastructureService,
    private readonly users: UserDirectoryService,
    private readonly audit: AuditService,
  ) {}

  async target(
    authz: AuthorizationContext,
    userId: string,
  ): Promise<{ repository: Repository; instance: GitInstanceHandle }> {
    const repository = await this.db.tenant(authz.tenantId, userId, (tx) =>
      RepositoriesService.load(tx, authz.tenantId, authz.repositoryId ?? ''),
    );
    return { repository, instance: await this.git.instance(repository.gitInstanceId) };
  }

  async listBranches(
    authz: AuthorizationContext,
    userId: string,
    query: PaginationQueryDto,
  ): Promise<Page<BranchDto>> {
    const { repository, instance } = await this.target(authz, userId);
    const page = decodePageCursor(query.cursor);
    const result = await forgejoCall(() =>
      instance.client.listBranches(
        { kind: 'admin' },
        repository.forgejoOwner,
        repository.forgejoName,
        page,
        query.limit,
      ),
    );
    return pageResult(
      result.items.map((b) => ({
        name: b.name,
        protected: b.protected,
        commitSha: b.commit.id,
        commitMessage: b.commit.message.split('\n')[0] ?? '',
      })),
      page,
      query.limit,
      result.total,
    );
  }

  async createBranch(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    dto: CreateBranchDto,
    meta: RequestMeta,
  ): Promise<BranchDto> {
    const { repository, instance } = await this.target(authz, actor.userId);
    const auth = await this.git.userAuth(actor.userId, instance);
    const branch = await forgejoCall(() =>
      instance.client.createBranch(
        auth,
        repository.forgejoOwner,
        repository.forgejoName,
        dto.name,
        dto.from,
      ),
    );
    await this.record(
      authz,
      actor,
      'branch.created',
      repository.id,
      { branch: dto.name, from: dto.from },
      meta,
    );
    return {
      name: branch.name,
      protected: branch.protected,
      commitSha: branch.commit.id,
      commitMessage: branch.commit.message.split('\n')[0] ?? '',
    };
  }

  async deleteBranch(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    name: string,
    meta: RequestMeta,
  ): Promise<void> {
    const { repository, instance } = await this.target(authz, actor.userId);
    if (name === repository.defaultBranch) throw notAllowed('The default branch cannot be deleted');
    const auth = await this.git.userAuth(actor.userId, instance);
    await forgejoCall(() =>
      instance.client.deleteBranch(auth, repository.forgejoOwner, repository.forgejoName, name),
    );
    await this.record(authz, actor, 'branch.deleted', repository.id, { branch: name }, meta);
  }

  async listCommits(
    authz: AuthorizationContext,
    userId: string,
    query: CommitsQueryDto,
  ): Promise<Page<CommitDto>> {
    const { repository, instance } = await this.target(authz, userId);
    const page = decodePageCursor(query.cursor);
    const result = await forgejoCall(() =>
      instance.client.listCommits(
        { kind: 'admin' },
        repository.forgejoOwner,
        repository.forgejoName,
        query.ref ?? repository.defaultBranch,
        page,
        query.limit,
        query.path || undefined,
      ),
    );
    const resolve = await this.users.resolver(result.items.map((c) => c.author));
    return pageResult(
      result.items.map((c) => ({
        sha: c.sha,
        message: c.commit.message,
        authorName: c.commit.author.name,
        authorEmail: c.commit.author.email,
        authoredAt: c.commit.author.date,
        author: c.author ? resolve(c.author) : null,
        parents: c.parents.map((p) => p.sha),
      })),
      page,
      query.limit,
      result.total,
    );
  }

  /** One directory level with the last commit that touched each entry. */
  async getTree(
    authz: AuthorizationContext,
    userId: string,
    query: ContentQueryDto,
  ): Promise<TreeDto> {
    const { repository, instance } = await this.target(authz, userId);
    const ref = query.ref ?? repository.defaultBranch;
    const path = (query.path ?? '').replace(/\/+$/, '');
    const data = await forgejoCall(() =>
      instance.client.getContents(repository.forgejoOwner, repository.forgejoName, path, ref),
    );
    if (!Array.isArray(data)) throw new NotFoundException('Not a directory');
    const shas = [...new Set(data.map((e) => e.last_commit_sha).filter((v): v is string => !!v))];
    const messages = new Map<string, string>();
    await Promise.all(
      shas.slice(0, LAST_COMMIT_LOOKUPS).map(async (sha) => {
        try {
          const c = await instance.client.getCommit(
            repository.forgejoOwner,
            repository.forgejoName,
            sha,
            false,
          );
          messages.set(sha, firstLine(c.commit.message));
        } catch {
          // A missing message is cosmetic; the listing still renders.
        }
      }),
    );
    const order = (t: string) => (t === 'dir' ? 0 : t === 'submodule' ? 1 : 2);
    const entries: TreeEntryDto[] = data
      .map((e) => ({
        name: e.name,
        path: e.path,
        type: e.type,
        size: e.size,
        lastCommit: lastCommit(e, messages),
      }))
      .sort((a, b) => order(a.type) - order(b.type) || a.name.localeCompare(b.name));
    return { ref, path, entries };
  }

  /** A text file for display; binary and very large files are described, not returned. */
  async getBlob(
    authz: AuthorizationContext,
    userId: string,
    query: ContentQueryDto,
  ): Promise<BlobDto> {
    const { repository, instance } = await this.target(authz, userId);
    const ref = query.ref ?? repository.defaultBranch;
    const path = query.path ?? '';
    if (!path) throw new NotFoundException('File not found');
    const data = await forgejoCall(() =>
      instance.client.getContents(repository.forgejoOwner, repository.forgejoName, path, ref),
    );
    if (Array.isArray(data) || data.type !== 'file') throw new NotFoundException('Not a file');
    const tooLarge = data.size > BLOB_DISPLAY_LIMIT;
    const bytes = !tooLarge && data.content ? Buffer.from(data.content, 'base64') : null;
    const binary = bytes ? isBinary(bytes) : false;
    let message = '';
    if (data.last_commit_sha) {
      try {
        const c = await instance.client.getCommit(
          repository.forgejoOwner,
          repository.forgejoName,
          data.last_commit_sha,
          false,
        );
        message = firstLine(c.commit.message);
      } catch {
        message = '';
      }
    }
    return {
      ref,
      path: data.path,
      name: data.name,
      sha: data.sha,
      size: data.size,
      binary,
      tooLarge,
      content: bytes && !binary ? bytes.toString('utf8') : null,
      lastCommit: lastCommit(
        data,
        new Map(data.last_commit_sha ? [[data.last_commit_sha, message]] : []),
      ),
    };
  }

  /** Commit metadata, changed files and the unified diff. */
  async getCommit(
    authz: AuthorizationContext,
    userId: string,
    sha: string,
  ): Promise<CommitDetailDto> {
    const { repository, instance } = await this.target(authz, userId);
    const [c, diff] = await Promise.all([
      forgejoCall(() =>
        instance.client.getCommit(repository.forgejoOwner, repository.forgejoName, sha),
      ),
      forgejoCall(() =>
        instance.client.getCommitDiff(
          repository.forgejoOwner,
          repository.forgejoName,
          sha,
          DIFF_LIMIT,
        ),
      ),
    ]);
    const resolve = await this.users.resolver([c.author]);
    // Forgejo's commit API has no per-file line counts; take them from the diff.
    const counts = diffStats(diff.text);
    const files = (c.files ?? []).map((f) => ({
      path: f.filename,
      status: f.status,
      additions: counts.get(f.filename)?.additions ?? f.additions ?? 0,
      deletions: counts.get(f.filename)?.deletions ?? f.deletions ?? 0,
    }));
    return {
      sha: c.sha,
      message: c.commit.message,
      authorName: c.commit.author.name,
      authorEmail: c.commit.author.email,
      authoredAt: c.commit.author.date,
      author: c.author ? resolve(c.author) : null,
      parents: c.parents.map((p) => p.sha),
      additions: c.stats?.additions ?? files.reduce((n, f) => n + f.additions, 0),
      deletions: c.stats?.deletions ?? files.reduce((n, f) => n + f.deletions, 0),
      files,
      diff: diff.text,
      diffTruncated: diff.truncated,
    };
  }

  /** Unified diff of a pull request (head against base). */
  async getPullDiff(authz: AuthorizationContext, userId: string, number: number): Promise<DiffDto> {
    const { repository, instance } = await this.target(authz, userId);
    const diff = await forgejoCall(() =>
      instance.client.getPullDiff(
        repository.forgejoOwner,
        repository.forgejoName,
        number,
        DIFF_LIMIT,
      ),
    );
    return { diff: diff.text, truncated: diff.truncated };
  }

  /** Every file path of a ref, for "Go to file". */
  async listFiles(
    authz: AuthorizationContext,
    userId: string,
    query: FileListQueryDto,
  ): Promise<FileListDto> {
    const { repository, instance } = await this.target(authz, userId);
    const ref = query.ref ?? repository.defaultBranch;
    const { owner, name } = { owner: repository.forgejoOwner, name: repository.forgejoName };
    const head = await forgejoCall(() => instance.client.getBranchHead(owner, name, ref));
    const tree = await forgejoCall(() =>
      instance.client.getTree(owner, name, head ?? ref, FILE_LIST_LIMIT),
    );
    const paths = tree.entries
      .filter((e) => e.type === 'blob')
      .map((e) => e.path)
      .sort((a, b) => a.localeCompare(b));
    return { ref, paths: paths.slice(0, FILE_LIST_LIMIT), truncated: tree.truncated };
  }

  /**
   * Creates or replaces files in one commit ("Add file" / "Upload files"). Runs
   * as the acting user, so Forgejo enforces write access and branch protection.
   */
  async commitFiles(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    dto: CommitFilesDto,
    meta: RequestMeta,
  ): Promise<CommittedFilesDto> {
    const paths = dto.files.map((f) => f.path.replace(/\/+$/, ''));
    if (paths.some((p) => !p || p.endsWith('/')))
      throw new BadRequestException('A file path is empty');
    if (new Set(paths).size !== paths.length) {
      throw new BadRequestException('The same path appears more than once');
    }
    for (const f of dto.files) {
      if (f.delete && (!f.sha || f.content !== undefined || f.fromPath)) {
        throw new BadRequestException('Deleting a file needs its sha and no content');
      }
      if (!f.delete && f.content === undefined)
        throw new BadRequestException('File content is missing');
      if (f.fromPath && !f.sha) throw new BadRequestException('Renaming a file needs its sha');
    }
    const total = dto.files.reduce((n, f) => n + Buffer.from(f.content ?? '', 'base64').length, 0);
    if (total > COMMIT_FILES_LIMIT) {
      throw new PayloadTooLargeException({
        code: ErrorCode.PAYLOAD_TOO_LARGE,
        message: 'Files in one commit may total at most 10 MiB; push larger changes with Git',
      });
    }
    const { repository, instance } = await this.target(authz, actor.userId);
    const { forgejoOwner: owner, forgejoName: name } = repository;
    const currentSha = async (path: string): Promise<string | null> => {
      try {
        const entry = await instance.client.getContents(owner, name, path, dto.branch);
        if (Array.isArray(entry)) throw new BadRequestException(`${path} is a directory`);
        return entry.sha;
      } catch (error) {
        if (error instanceof ForgejoApiError && error.status === 404) return null;
        throw toHttpError(error);
      }
    };
    const changed = (path: string) =>
      new ConflictException({
        code: ErrorCode.CONFLICT,
        message: `${path} was changed by someone else since you opened it; reload and apply your edit again`,
      });
    const operations = await Promise.all(
      dto.files.map(async (f, i) => {
        const path = paths[i]!;
        const source = f.fromPath ?? path;
        const existing = await currentSha(source);
        // Edits, renames and deletes are based on what the user saw.
        if (f.sha && existing !== f.sha) throw changed(source);
        if (f.fromPath && f.fromPath !== path && (await currentSha(path))) {
          throw new ConflictException({
            code: ErrorCode.CONFLICT,
            message: `${path} already exists`,
          });
        }
        if (f.delete) return { operation: 'delete' as const, path, sha: existing! };
        if (existing) {
          return {
            operation: 'update' as const,
            path,
            content: f.content!,
            sha: existing,
            ...(f.fromPath && f.fromPath !== path ? { from_path: f.fromPath } : {}),
          };
        }
        return { operation: 'create' as const, path, content: f.content! };
      }),
    );
    const auth = await this.git.userAuth(actor.userId, instance);
    let result: { commit: { sha: string } };
    try {
      result = await instance.client.changeFiles(auth, owner, name, {
        branch: dto.branch,
        ...(dto.newBranch ? { new_branch: dto.newBranch } : {}),
        message: dto.message,
        files: operations,
      });
    } catch (error) {
      if (error instanceof ForgejoApiError && (error.status === 403 || error.status === 405)) {
        throw new ForbiddenException({
          code: ErrorCode.FORBIDDEN,
          message: dto.newBranch
            ? 'You cannot create this branch'
            : `${dto.branch} is protected: commit to a new branch and open a pull request`,
        });
      }
      throw toHttpError(error);
    }
    const branch = dto.newBranch ?? dto.branch;
    await this.record(
      authz,
      actor,
      'repository.files_committed',
      repository.id,
      { branch, files: paths.length, commit: result.commit.sha },
      meta,
    );
    return { commitSha: result.commit.sha, branch, paths };
  }

  async listProtections(
    authz: AuthorizationContext,
    userId: string,
  ): Promise<BranchProtectionResponseDto[]> {
    const { repository, instance } = await this.target(authz, userId);
    const rules = await forgejoCall(() =>
      instance.client.listBranchProtections(repository.forgejoOwner, repository.forgejoName),
    );
    return rules.map(toProtectionDto);
  }

  /** Creates or replaces the protection rule for a branch name/pattern. */
  async putProtection(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    dto: BranchProtectionDto,
    meta: RequestMeta,
  ): Promise<BranchProtectionResponseDto> {
    const { pattern } = dto;
    const { repository, instance } = await this.target(authz, actor.userId);
    const rule: FgBranchProtection = {
      rule_name: pattern,
      enable_push: dto.allowDirectPush ?? false,
      required_approvals: dto.requiredApprovals ?? 1,
      block_on_rejected_reviews: dto.blockOnRejectedReviews ?? true,
      dismiss_stale_approvals: dto.dismissStaleApprovals ?? true,
    };
    const saved = await forgejoCall(async () => {
      const existing = (
        await instance.client.listBranchProtections(repository.forgejoOwner, repository.forgejoName)
      ).find((r) => r.rule_name === pattern);
      return existing
        ? instance.client.editBranchProtection(
            repository.forgejoOwner,
            repository.forgejoName,
            pattern,
            rule,
          )
        : instance.client.createBranchProtection(
            repository.forgejoOwner,
            repository.forgejoName,
            rule,
          );
    });
    await this.record(authz, actor, 'branch_protection.updated', repository.id, { ...dto }, meta);
    return toProtectionDto(saved);
  }

  async deleteProtection(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    pattern: string,
    meta: RequestMeta,
  ): Promise<void> {
    const { repository, instance } = await this.target(authz, actor.userId);
    await forgejoCall(() =>
      instance.client.deleteBranchProtection(
        repository.forgejoOwner,
        repository.forgejoName,
        pattern,
      ),
    );
    await this.record(authz, actor, 'branch_protection.deleted', repository.id, { pattern }, meta);
  }

  private record(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    action: string,
    repositoryId: string,
    metadata: Record<string, string | number | boolean | undefined>,
    meta: RequestMeta,
  ) {
    const clean = Object.fromEntries(
      Object.entries(metadata).filter(([, v]) => v !== undefined),
    ) as Record<string, string | number | boolean>;
    return this.db.tenant(authz.tenantId, actor.userId, (tx) =>
      this.audit.record(
        tx,
        {
          tenantId: authz.tenantId,
          actorUserId: actor.userId,
          action: action as AuditAction,
          targetType: 'repository',
          targetId: repositoryId,
          metadata: clean,
        },
        meta,
      ),
    );
  }
}

function lastCommit(entry: FgContentEntry, messages: Map<string, string>): LastCommitDto | null {
  if (!entry.last_commit_sha) return null;
  return {
    sha: entry.last_commit_sha,
    message: messages.get(entry.last_commit_sha) ?? '',
    committedAt: entry.last_commit_when ?? '',
  };
}

/** Added/removed line counts per file of a unified git diff. */
export function diffStats(diff: string): Map<string, { additions: number; deletions: number }> {
  const stats = new Map<string, { additions: number; deletions: number }>();
  let current: { additions: number; deletions: number } | null = null;
  let inHunk = false;
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      const match = / b\/(.+)$/.exec(line);
      current = { additions: 0, deletions: 0 };
      if (match?.[1]) stats.set(match[1], current);
      inHunk = false;
    } else if (line.startsWith('@@')) {
      inHunk = true;
    } else if (current && inHunk) {
      if (line.startsWith('+')) current.additions += 1;
      else if (line.startsWith('-')) current.deletions += 1;
    }
  }
  return stats;
}
