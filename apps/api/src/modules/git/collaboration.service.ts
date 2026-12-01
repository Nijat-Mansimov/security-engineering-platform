import { ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import { ForgejoApiError, type FgIssue, type FgPullRequest } from '@sep/forgejo';
import { ErrorCode, Permission } from '@sep/shared-types';
import type {
  AuthenticatedPrincipal,
  AuthorizationContext,
  RequestMeta,
} from '../../common/auth/principal';
import { decodePageCursor, pageResult, type Page } from '../../common/pagination/pagination';
import { DatabaseService } from '../../infrastructure/database/database.service';
import { type AuditAction, AuditService } from '../audit/audit.service';
import type {
  ChangedFileDto,
  CommentDto,
  CreateCommentDto,
  CreateIssueDto,
  CreatePullRequestDto,
  CreateReviewDto,
  IssueDto,
  MergePullRequestDto,
  PullRequestDto,
  ReviewDto,
  StateQueryDto,
  UpdateIssueDto,
  UpdatePullRequestDto,
  UserRefDto,
} from './dto/git.dto';
import type { PaginationQueryDto } from '../../common/pagination/pagination';
import { forgejoCall, toHttpError } from './forgejo-errors';
import { GitInfrastructureService } from './git-infrastructure.service';
import { RepositoryContentService } from './repository-content.service';
import { UserDirectoryService } from './user-directory.service';

const REVIEW_EVENT = {
  APPROVE: 'APPROVED',
  REQUEST_CHANGES: 'REQUEST_CHANGES',
  COMMENT: 'COMMENT',
} as const;

/** Pull requests, code review and issues — always acting as the user in Forgejo. */
const MERGE_RETRIES = 3;
const MERGE_RETRY_DELAY_MS = 1000;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

@Injectable()
export class CollaborationService {
  constructor(
    private readonly db: DatabaseService,
    private readonly git: GitInfrastructureService,
    private readonly content: RepositoryContentService,
    private readonly users: UserDirectoryService,
    private readonly audit: AuditService,
  ) {}

  private async userTarget(authz: AuthorizationContext, userId: string) {
    const { repository, instance } = await this.content.target(authz, userId);
    const auth = await this.git.userAuth(userId, instance);
    return {
      repository,
      instance,
      auth,
      owner: repository.forgejoOwner,
      name: repository.forgejoName,
    };
  }

  private toPullDto(
    pr: FgPullRequest,
    resolve: (u: FgPullRequest['user'] | null) => UserRefDto,
  ): PullRequestDto {
    return {
      number: pr.number,
      title: pr.title,
      body: pr.body ?? '',
      state: pr.merged ? 'merged' : pr.state,
      author: resolve(pr.user),
      head: pr.head.ref,
      headSha: pr.head.sha,
      base: pr.base.ref,
      mergeable: pr.mergeable,
      mergeCommitSha: pr.merge_commit_sha,
      mergedBy: pr.merged_by ? resolve(pr.merged_by) : null,
      mergedAt: pr.merged_at,
      createdAt: pr.created_at,
      updatedAt: pr.updated_at,
    };
  }

  private toIssueDto(issue: FgIssue, resolve: (u: FgIssue['user']) => UserRefDto): IssueDto {
    return {
      number: issue.number,
      title: issue.title,
      body: issue.body ?? '',
      state: issue.state,
      author: resolve(issue.user),
      comments: issue.comments,
      createdAt: issue.created_at,
      updatedAt: issue.updated_at,
      closedAt: issue.closed_at,
    };
  }

  // ------------------------------------------------------------ pull requests

  async listPulls(
    authz: AuthorizationContext,
    userId: string,
    query: StateQueryDto,
  ): Promise<Page<PullRequestDto>> {
    const { owner, name, instance, auth } = await this.userTarget(authz, userId);
    const page = decodePageCursor(query.cursor);
    const result = await forgejoCall(() =>
      instance.client.listPulls(auth, owner, name, query.state ?? 'open', page, query.limit),
    );
    const resolve = await this.users.resolver(result.items.flatMap((p) => [p.user, p.merged_by]));
    return pageResult(
      result.items.map((p) => this.toPullDto(p, resolve)),
      page,
      query.limit,
      result.total,
    );
  }

  async createPull(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    dto: CreatePullRequestDto,
    meta: RequestMeta,
  ): Promise<PullRequestDto> {
    const { owner, name, instance, auth, repository } = await this.userTarget(authz, actor.userId);
    const pr = await forgejoCall(() =>
      instance.client.createPull(auth, owner, name, {
        head: dto.head,
        base: dto.base,
        title: dto.title,
        body: dto.body,
      }),
    );
    await this.record(
      authz,
      actor,
      'pull_request.created',
      repository.id,
      { number: pr.number },
      meta,
    );
    return this.toPullDto(pr, await this.users.resolver([pr.user]));
  }

  async getPull(
    authz: AuthorizationContext,
    userId: string,
    index: number,
  ): Promise<PullRequestDto> {
    const { owner, name, instance, auth } = await this.userTarget(authz, userId);
    const pr = await forgejoCall(() => instance.client.getPull(auth, owner, name, index));
    return this.toPullDto(pr, await this.users.resolver([pr.user, pr.merged_by]));
  }

  async updatePull(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    index: number,
    dto: UpdatePullRequestDto,
    meta: RequestMeta,
  ): Promise<PullRequestDto> {
    const { owner, name, instance, auth, repository } = await this.userTarget(authz, actor.userId);
    // Forgejo additionally restricts edits to the author or repository writers.
    const pr = await forgejoCall(() => instance.client.editPull(auth, owner, name, index, dto));
    if (dto.state) {
      await this.record(
        authz,
        actor,
        `pull_request.${dto.state === 'closed' ? 'closed' : 'reopened'}`,
        repository.id,
        { number: index },
        meta,
      );
    }
    return this.toPullDto(pr, await this.users.resolver([pr.user, pr.merged_by]));
  }

  /** Branch protection (required approvals etc.) is enforced by Forgejo for the acting user. */
  async mergePull(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    index: number,
    dto: MergePullRequestDto,
    meta: RequestMeta,
  ): Promise<PullRequestDto> {
    const { owner, name, instance, auth, repository } = await this.userTarget(authz, actor.userId);
    const method = dto.method ?? 'merge';
    // Right after a push Forgejo re-checks mergeability for a few seconds and
    // rejects merges meanwhile; retry briefly before reporting a real block.
    for (let attempt = 0; ; attempt += 1) {
      try {
        await instance.client.mergePull(auth, owner, name, index, method, dto.message);
        break;
      } catch (error) {
        if (!(error instanceof ForgejoApiError) || (error.status !== 405 && error.status !== 409)) {
          throw toHttpError(error);
        }
        if (attempt < MERGE_RETRIES) {
          await sleep(MERGE_RETRY_DELAY_MS * (attempt + 1));
          continue;
        }
        const pull = await instance.client.getPull(auth, owner, name, index).catch(() => null);
        throw new ConflictException({
          code: ErrorCode.MERGE_CONFLICT,
          message:
            pull && !pull.mergeable
              ? 'The branch has conflicts with the base branch'
              : `Merge blocked by branch protection${error.forgejoMessage ? `: ${error.forgejoMessage}` : ' (required approvals or rejected reviews)'}`,
        });
      }
    }
    await this.record(
      authz,
      actor,
      'pull_request.merged',
      repository.id,
      { number: index, method },
      meta,
    );
    return this.getPull(authz, actor.userId, index);
  }

  async listPullFiles(
    authz: AuthorizationContext,
    userId: string,
    index: number,
    query: PaginationQueryDto,
  ): Promise<Page<ChangedFileDto>> {
    const { owner, name, instance, auth } = await this.userTarget(authz, userId);
    const page = decodePageCursor(query.cursor);
    const result = await forgejoCall(() =>
      instance.client.listPullFiles(auth, owner, name, index, page, query.limit),
    );
    return pageResult(
      result.items.map((f) => ({
        path: f.filename,
        status: f.status,
        additions: f.additions,
        deletions: f.deletions,
        previousPath: f.previous_filename ?? null,
      })),
      page,
      query.limit,
      result.total,
    );
  }

  async listReviews(
    authz: AuthorizationContext,
    userId: string,
    index: number,
  ): Promise<ReviewDto[]> {
    const { owner, name, instance, auth } = await this.userTarget(authz, userId);
    const reviews = await forgejoCall(() => instance.client.listReviews(auth, owner, name, index));
    const comments = await Promise.all(
      reviews.map((r) =>
        r.comments_count > 0
          ? forgejoCall(() => instance.client.listReviewComments(auth, owner, name, index, r.id))
          : Promise.resolve([]),
      ),
    );
    const resolve = await this.users.resolver([
      ...reviews.map((r) => r.user),
      ...comments.flat().map((c) => c.user),
    ]);
    return reviews.map((r, i) => ({
      id: r.id,
      state: r.state,
      body: r.body ?? '',
      author: resolve(r.user),
      commitSha: r.commit_id,
      stale: r.stale,
      submittedAt: r.submitted_at,
      comments: (comments[i] ?? []).map((c) => ({
        id: c.id,
        path: c.path,
        body: c.body,
        line: c.position ?? c.original_position ?? null,
        author: resolve(c.user),
      })),
    }));
  }

  async createReview(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    index: number,
    dto: CreateReviewDto,
    meta: RequestMeta,
  ): Promise<ReviewDto> {
    if (dto.event !== 'COMMENT' && !authz.permissions.has(Permission.PULL_REQUEST_APPROVE)) {
      throw new ForbiddenException();
    }
    const { owner, name, instance, auth, repository } = await this.userTarget(authz, actor.userId);
    const review = await forgejoCall(() =>
      instance.client.createReview(auth, owner, name, index, {
        event: REVIEW_EVENT[dto.event],
        body: dto.body,
        comments: dto.comments?.map((c) => ({
          path: c.path,
          body: c.body,
          ...(c.line ? { new_position: c.line } : {}),
          ...(c.oldLine ? { old_position: c.oldLine } : {}),
        })),
      }),
    );
    await this.record(
      authz,
      actor,
      'pull_request.reviewed',
      repository.id,
      { number: index, event: dto.event },
      meta,
    );
    const resolve = await this.users.resolver([review.user]);
    return {
      id: review.id,
      state: review.state,
      body: review.body ?? '',
      author: resolve(review.user),
      commitSha: review.commit_id,
      stale: review.stale,
      submittedAt: review.submitted_at,
      comments: [],
    };
  }

  // ---------------------------------------------------------------- issues

  async listIssues(
    authz: AuthorizationContext,
    userId: string,
    query: StateQueryDto,
  ): Promise<Page<IssueDto>> {
    const { owner, name, instance, auth } = await this.userTarget(authz, userId);
    const page = decodePageCursor(query.cursor);
    const result = await forgejoCall(() =>
      instance.client.listIssues(auth, owner, name, query.state ?? 'open', page, query.limit),
    );
    const resolve = await this.users.resolver(result.items.map((i) => i.user));
    return pageResult(
      result.items.map((i) => this.toIssueDto(i, resolve)),
      page,
      query.limit,
      result.total,
    );
  }

  async createIssue(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    dto: CreateIssueDto,
    meta: RequestMeta,
  ): Promise<IssueDto> {
    const { owner, name, instance, auth, repository } = await this.userTarget(authz, actor.userId);
    const issue = await forgejoCall(() => instance.client.createIssue(auth, owner, name, dto));
    await this.record(authz, actor, 'issue.created', repository.id, { number: issue.number }, meta);
    return this.toIssueDto(issue, await this.users.resolver([issue.user]));
  }

  async getIssue(authz: AuthorizationContext, userId: string, index: number): Promise<IssueDto> {
    const { owner, name, instance, auth } = await this.userTarget(authz, userId);
    const issue = await forgejoCall(() => instance.client.getIssue(auth, owner, name, index));
    if (issue.pull_request) throw new ConflictException('This number refers to a pull request');
    return this.toIssueDto(issue, await this.users.resolver([issue.user]));
  }

  async updateIssue(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    index: number,
    dto: UpdateIssueDto,
    meta: RequestMeta,
  ): Promise<IssueDto> {
    const { owner, name, instance, auth, repository } = await this.userTarget(authz, actor.userId);
    const issue = await forgejoCall(() => instance.client.editIssue(auth, owner, name, index, dto));
    if (dto.state) {
      await this.record(
        authz,
        actor,
        `issue.${dto.state === 'closed' ? 'closed' : 'reopened'}`,
        repository.id,
        { number: index },
        meta,
      );
    }
    return this.toIssueDto(issue, await this.users.resolver([issue.user]));
  }

  async listComments(
    authz: AuthorizationContext,
    userId: string,
    index: number,
  ): Promise<CommentDto[]> {
    const { owner, name, instance, auth } = await this.userTarget(authz, userId);
    const comments = await forgejoCall(() =>
      instance.client.listComments(auth, owner, name, index),
    );
    const resolve = await this.users.resolver(comments.map((c) => c.user));
    return comments.map((c) => ({
      id: c.id,
      body: c.body,
      author: resolve(c.user),
      createdAt: c.created_at,
    }));
  }

  async createComment(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    index: number,
    dto: CreateCommentDto,
  ): Promise<CommentDto> {
    const { owner, name, instance, auth } = await this.userTarget(authz, actor.userId);
    const comment = await forgejoCall(() =>
      instance.client.createComment(auth, owner, name, index, dto.body),
    );
    const resolve = await this.users.resolver([comment.user]);
    return {
      id: comment.id,
      body: comment.body,
      author: resolve(comment.user),
      createdAt: comment.created_at,
    };
  }

  private record(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    action: string,
    repositoryId: string,
    metadata: Record<string, string | number>,
    meta: RequestMeta,
  ) {
    return this.db.tenant(authz.tenantId, actor.userId, (tx) =>
      this.audit.record(
        tx,
        {
          tenantId: authz.tenantId,
          actorUserId: actor.userId,
          action: action as AuditAction,
          targetType: 'repository',
          targetId: repositoryId,
          metadata,
        },
        meta,
      ),
    );
  }
}
