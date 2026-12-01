import { Injectable } from '@nestjs/common';
import type { FgLabel, FgMilestone, FgRelease } from '@sep/forgejo';
import type {
  AuthenticatedPrincipal,
  AuthorizationContext,
  RequestMeta,
} from '../../common/auth/principal';
import {
  decodePageCursor,
  pageResult,
  type Page,
  type PaginationQueryDto,
} from '../../common/pagination/pagination';
import { DatabaseService } from '../../infrastructure/database/database.service';
import { type AuditAction, AuditService } from '../audit/audit.service';
import type {
  CreateLabelDto,
  CreateMilestoneDto,
  CreateReleaseDto,
  CreateTagDto,
  CreateWikiPageDto,
  LabelDto,
  MilestoneDto,
  ReleaseDto,
  TagDto,
  UpdateLabelDto,
  UpdateMilestoneDto,
  UpdateReleaseDto,
  UpdateWikiPageDto,
  WikiPageDto,
  WikiPageSummaryDto,
} from './dto/git.dto';
import { forgejoCall } from './forgejo-errors';
import { GitInfrastructureService } from './git-infrastructure.service';
import { RepositoryContentService } from './repository-content.service';
import { UserDirectoryService } from './user-directory.service';

const toLabel = (l: FgLabel): LabelDto => ({
  id: l.id,
  name: l.name,
  color: `#${l.color.replace(/^#/, '')}`,
  description: l.description ?? '',
});

const toMilestone = (m: FgMilestone): MilestoneDto => ({
  id: m.id,
  title: m.title,
  description: m.description ?? '',
  state: m.state,
  openIssues: m.open_issues,
  closedIssues: m.closed_issues,
  dueOn: m.due_on,
});

/**
 * Labels, milestones, tags, releases and wiki — Forgejo features exposed
 * through the platform. Every call runs as the acting user, so Forgejo applies
 * its own write checks in addition to the platform permission on the route.
 */
@Injectable()
export class RepositoryExtrasService {
  constructor(
    private readonly db: DatabaseService,
    private readonly git: GitInfrastructureService,
    private readonly content: RepositoryContentService,
    private readonly users: UserDirectoryService,
    private readonly audit: AuditService,
  ) {}

  private async target(authz: AuthorizationContext, userId: string) {
    const { repository, instance } = await this.content.target(authz, userId);
    const auth = await this.git.userAuth(userId, instance);
    return {
      repository,
      client: instance.client,
      auth,
      owner: repository.forgejoOwner,
      name: repository.forgejoName,
    };
  }

  // ---------------------------------------------------------------- labels

  async listLabels(authz: AuthorizationContext, userId: string): Promise<LabelDto[]> {
    const t = await this.target(authz, userId);
    return (await forgejoCall(() => t.client.listLabels(t.auth, t.owner, t.name))).map(toLabel);
  }

  async createLabel(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    dto: CreateLabelDto,
  ): Promise<LabelDto> {
    const t = await this.target(authz, actor.userId);
    const label = await forgejoCall(() =>
      t.client.createLabel(t.auth, t.owner, t.name, {
        name: dto.name,
        color: `#${dto.color.replace(/^#/, '')}`,
        description: dto.description,
      }),
    );
    return toLabel(label);
  }

  async updateLabel(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    id: number,
    dto: UpdateLabelDto,
  ): Promise<LabelDto> {
    const t = await this.target(authz, actor.userId);
    const label = await forgejoCall(() =>
      t.client.editLabel(t.auth, t.owner, t.name, id, {
        ...(dto.name ? { name: dto.name } : {}),
        ...(dto.color ? { color: `#${dto.color.replace(/^#/, '')}` } : {}),
        ...(dto.description !== undefined ? { description: dto.description } : {}),
      }),
    );
    return toLabel(label);
  }

  async deleteLabel(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    id: number,
  ): Promise<void> {
    const t = await this.target(authz, actor.userId);
    await forgejoCall(() => t.client.deleteLabel(t.auth, t.owner, t.name, id));
  }

  /** Works for issues and pull requests (pull requests are issues in Forgejo). */
  async setLabels(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    index: number,
    labelIds: number[],
  ): Promise<LabelDto[]> {
    const t = await this.target(authz, actor.userId);
    return (
      await forgejoCall(() => t.client.replaceIssueLabels(t.auth, t.owner, t.name, index, labelIds))
    ).map(toLabel);
  }

  // ------------------------------------------------------------ milestones

  async listMilestones(
    authz: AuthorizationContext,
    userId: string,
    state: string,
  ): Promise<MilestoneDto[]> {
    const t = await this.target(authz, userId);
    return (await forgejoCall(() => t.client.listMilestones(t.auth, t.owner, t.name, state))).map(
      toMilestone,
    );
  }

  async createMilestone(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    dto: CreateMilestoneDto,
  ): Promise<MilestoneDto> {
    const t = await this.target(authz, actor.userId);
    return toMilestone(
      await forgejoCall(() =>
        t.client.createMilestone(t.auth, t.owner, t.name, {
          title: dto.title,
          description: dto.description,
          ...(dto.dueOn ? { due_on: dto.dueOn } : {}),
        }),
      ),
    );
  }

  async updateMilestone(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    id: number,
    dto: UpdateMilestoneDto,
  ): Promise<MilestoneDto> {
    const t = await this.target(authz, actor.userId);
    return toMilestone(
      await forgejoCall(() =>
        t.client.editMilestone(t.auth, t.owner, t.name, id, {
          ...(dto.title ? { title: dto.title } : {}),
          ...(dto.description !== undefined ? { description: dto.description } : {}),
          ...(dto.dueOn ? { due_on: dto.dueOn } : {}),
          ...(dto.state ? { state: dto.state } : {}),
        }),
      ),
    );
  }

  async deleteMilestone(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    id: number,
  ): Promise<void> {
    const t = await this.target(authz, actor.userId);
    await forgejoCall(() => t.client.deleteMilestone(t.auth, t.owner, t.name, id));
  }

  async setMilestone(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    index: number,
    milestoneId: number | null,
  ): Promise<void> {
    const t = await this.target(authz, actor.userId);
    await forgejoCall(() =>
      t.client.editIssue(t.auth, t.owner, t.name, index, { milestone: milestoneId ?? 0 }),
    );
  }

  // -------------------------------------------------------- tags/releases

  async listTags(
    authz: AuthorizationContext,
    userId: string,
    query: PaginationQueryDto,
  ): Promise<Page<TagDto>> {
    const t = await this.target(authz, userId);
    const page = decodePageCursor(query.cursor);
    const result = await forgejoCall(() =>
      t.client.listTags(t.auth, t.owner, t.name, page, query.limit),
    );
    return pageResult(
      result.items.map((tag) => ({
        name: tag.name,
        commitSha: tag.commit.sha,
        message: tag.message ?? '',
      })),
      page,
      query.limit,
      result.total,
    );
  }

  async createTag(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    dto: CreateTagDto,
    meta: RequestMeta,
  ): Promise<TagDto> {
    const t = await this.target(authz, actor.userId);
    const tag = await forgejoCall(() =>
      t.client.createTag(t.auth, t.owner, t.name, {
        tag_name: dto.name,
        target: dto.target,
        message: dto.message,
      }),
    );
    await this.record(authz, actor, 'tag.created', t.repository.id, { tag: dto.name }, meta);
    return { name: tag.name, commitSha: tag.commit.sha, message: tag.message ?? '' };
  }

  async deleteTag(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    name: string,
    meta: RequestMeta,
  ): Promise<void> {
    const t = await this.target(authz, actor.userId);
    await forgejoCall(() => t.client.deleteTag(t.auth, t.owner, t.name, name));
    await this.record(authz, actor, 'tag.deleted', t.repository.id, { tag: name }, meta);
  }

  private async toRelease(release: FgRelease): Promise<ReleaseDto> {
    const resolve = await this.users.resolver([release.author]);
    return {
      id: release.id,
      tag: release.tag_name,
      name: release.name,
      body: release.body ?? '',
      draft: release.draft,
      prerelease: release.prerelease,
      author: resolve(release.author),
      createdAt: release.created_at,
      publishedAt: release.published_at,
    };
  }

  async listReleases(
    authz: AuthorizationContext,
    userId: string,
    query: PaginationQueryDto,
  ): Promise<Page<ReleaseDto>> {
    const t = await this.target(authz, userId);
    const page = decodePageCursor(query.cursor);
    const result = await forgejoCall(() =>
      t.client.listReleases(t.auth, t.owner, t.name, page, query.limit),
    );
    const items = await Promise.all(result.items.map((r) => this.toRelease(r)));
    return pageResult(items, page, query.limit, result.total);
  }

  async getRelease(authz: AuthorizationContext, userId: string, id: number): Promise<ReleaseDto> {
    const t = await this.target(authz, userId);
    return this.toRelease(
      await forgejoCall(() => t.client.getRelease(t.auth, t.owner, t.name, id)),
    );
  }

  async createRelease(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    dto: CreateReleaseDto,
    meta: RequestMeta,
  ): Promise<ReleaseDto> {
    const t = await this.target(authz, actor.userId);
    const release = await forgejoCall(() =>
      t.client.createRelease(t.auth, t.owner, t.name, {
        tag_name: dto.tag,
        target_commitish: dto.target,
        name: dto.name,
        body: dto.body,
        draft: dto.draft ?? false,
        prerelease: dto.prerelease ?? false,
      }),
    );
    await this.record(
      authz,
      actor,
      'release.created',
      t.repository.id,
      { tag: dto.tag, releaseId: release.id },
      meta,
    );
    return this.toRelease(release);
  }

  async updateRelease(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    id: number,
    dto: UpdateReleaseDto,
    meta: RequestMeta,
  ): Promise<ReleaseDto> {
    const t = await this.target(authz, actor.userId);
    const release = await forgejoCall(() => t.client.editRelease(t.auth, t.owner, t.name, id, dto));
    await this.record(authz, actor, 'release.updated', t.repository.id, { releaseId: id }, meta);
    return this.toRelease(release);
  }

  async deleteRelease(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    id: number,
    meta: RequestMeta,
  ): Promise<void> {
    const t = await this.target(authz, actor.userId);
    await forgejoCall(() => t.client.deleteRelease(t.auth, t.owner, t.name, id));
    await this.record(authz, actor, 'release.deleted', t.repository.id, { releaseId: id }, meta);
  }

  // ------------------------------------------------------------------ wiki

  async listWikiPages(authz: AuthorizationContext, userId: string): Promise<WikiPageSummaryDto[]> {
    const t = await this.target(authz, userId);
    const pages = await forgejoCall(() => t.client.listWikiPages(t.auth, t.owner, t.name));
    return pages.map((p) => ({
      page: p.sub_url,
      title: p.title,
      lastCommitSha: p.last_commit?.sha ?? null,
      updatedAt: p.last_commit?.author?.date ?? null,
    }));
  }

  async getWikiPage(
    authz: AuthorizationContext,
    userId: string,
    page: string,
  ): Promise<WikiPageDto> {
    const t = await this.target(authz, userId);
    const wiki = await forgejoCall(() => t.client.getWikiPage(t.auth, t.owner, t.name, page));
    return {
      page: wiki.sub_url,
      title: wiki.title,
      lastCommitSha: wiki.last_commit?.sha ?? null,
      updatedAt: wiki.last_commit?.author?.date ?? null,
      content: Buffer.from(wiki.content_base64 ?? '', 'base64').toString('utf8'),
    };
  }

  async createWikiPage(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    dto: CreateWikiPageDto,
  ): Promise<WikiPageDto> {
    const t = await this.target(authz, actor.userId);
    const wiki = await forgejoCall(() => t.client.createWikiPage(t.auth, t.owner, t.name, dto));
    return this.getWikiPage(authz, actor.userId, wiki.sub_url);
  }

  async updateWikiPage(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    page: string,
    dto: UpdateWikiPageDto,
  ): Promise<WikiPageDto> {
    const t = await this.target(authz, actor.userId);
    // Forgejo renames the page when no title is sent: keep the current title.
    const title =
      dto.title ??
      (await forgejoCall(() => t.client.getWikiPage(t.auth, t.owner, t.name, page))).title;
    const wiki = await forgejoCall(() =>
      t.client.editWikiPage(t.auth, t.owner, t.name, page, { ...dto, title }),
    );
    return this.getWikiPage(authz, actor.userId, wiki.sub_url);
  }

  async deleteWikiPage(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    page: string,
  ): Promise<void> {
    const t = await this.target(authz, actor.userId);
    await forgejoCall(() => t.client.deleteWikiPage(t.auth, t.owner, t.name, page));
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
