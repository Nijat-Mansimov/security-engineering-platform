import { Injectable } from '@nestjs/common';
import type { AuthenticatedPrincipal, AuthorizationContext } from '../../common/auth/principal';
import {
  decodePageCursor,
  pageResult,
  type Page,
  type PaginationQueryDto,
} from '../../common/pagination/pagination';
import { DatabaseService } from '../../infrastructure/database/database.service';
import type {
  NotificationDto,
  NotificationsQueryDto,
  StarStatusDto,
  UserRefDto,
  WatchStatusDto,
} from './dto/git.dto';
import { forgejoCall } from './forgejo-errors';
import { GitInfrastructureService } from './git-infrastructure.service';
import { RepositoryContentService } from './repository-content.service';
import { UserDirectoryService } from './user-directory.service';

/** Stars, watching and the notification inbox (Forgejo, acting as the user). */
@Injectable()
export class SocialService {
  constructor(
    private readonly db: DatabaseService,
    private readonly git: GitInfrastructureService,
    private readonly content: RepositoryContentService,
    private readonly users: UserDirectoryService,
  ) {}

  private async target(authz: AuthorizationContext, userId: string) {
    const { repository, instance } = await this.content.target(authz, userId);
    const auth = await this.git.userAuth(userId, instance);
    return {
      client: instance.client,
      auth,
      owner: repository.forgejoOwner,
      name: repository.forgejoName,
    };
  }

  async starStatus(authz: AuthorizationContext, userId: string): Promise<StarStatusDto> {
    const t = await this.target(authz, userId);
    return { starred: await forgejoCall(() => t.client.isStarred(t.auth, t.owner, t.name)) };
  }

  async setStar(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    starred: boolean,
  ): Promise<StarStatusDto> {
    const t = await this.target(authz, actor.userId);
    await forgejoCall(() =>
      starred ? t.client.star(t.auth, t.owner, t.name) : t.client.unstar(t.auth, t.owner, t.name),
    );
    return { starred };
  }

  async stargazers(
    authz: AuthorizationContext,
    userId: string,
    query: PaginationQueryDto,
  ): Promise<Page<UserRefDto>> {
    const t = await this.target(authz, userId);
    const page = decodePageCursor(query.cursor);
    const result = await forgejoCall(() =>
      t.client.listStargazers(t.owner, t.name, page, query.limit),
    );
    const resolve = await this.users.resolver(result.items);
    return pageResult(result.items.map(resolve), page, query.limit, result.total);
  }

  async watchStatus(authz: AuthorizationContext, userId: string): Promise<WatchStatusDto> {
    const t = await this.target(authz, userId);
    const info = await forgejoCall(() => t.client.getSubscription(t.auth, t.owner, t.name));
    return { watching: info.subscribed };
  }

  async setWatch(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    watching: boolean,
  ): Promise<WatchStatusDto> {
    const t = await this.target(authz, actor.userId);
    await forgejoCall(async () => {
      if (watching) await t.client.subscribe(t.auth, t.owner, t.name);
      else await t.client.unsubscribe(t.auth, t.owner, t.name);
    });
    return { watching };
  }

  async watchers(
    authz: AuthorizationContext,
    userId: string,
    query: PaginationQueryDto,
  ): Promise<Page<UserRefDto>> {
    const t = await this.target(authz, userId);
    const page = decodePageCursor(query.cursor);
    const result = await forgejoCall(() =>
      t.client.listWatchers(t.owner, t.name, page, query.limit),
    );
    const resolve = await this.users.resolver(result.items);
    return pageResult(result.items.map(resolve), page, query.limit, result.total);
  }

  /**
   * The user's inbox. Forgejo URLs are never returned; repositories are mapped
   * to platform ids, and entries for repositories the user can no longer see
   * are dropped.
   */
  async notifications(
    userId: string,
    query: NotificationsQueryDto,
  ): Promise<Page<NotificationDto>> {
    const instance = await this.git.instance(await this.git.sharedId());
    const auth = await this.git.userAuth(userId, instance);
    const page = decodePageCursor(query.cursor);
    const result = await forgejoCall(() =>
      instance.client.listNotifications(auth, query.all ?? false, page, query.limit),
    );
    const keys = [
      ...new Set(result.items.map((n) => n.repository?.full_name).filter((k): k is string => !!k)),
    ];
    const repos = keys.length
      ? await this.db.user(userId, (tx) =>
          tx.repository.findMany({
            where: {
              OR: keys.map((k) => {
                const [owner, name] = k.split('/');
                return { forgejoOwner: owner ?? '', forgejoName: name ?? '' };
              }),
            },
            select: {
              id: true,
              tenantId: true,
              ownerSlug: true,
              name: true,
              forgejoOwner: true,
              forgejoName: true,
            },
          }),
        )
      : [];
    const byKey = new Map(repos.map((r) => [`${r.forgejoOwner}/${r.forgejoName}`, r]));
    const items = result.items
      .filter((n) => !n.repository || byKey.has(n.repository.full_name))
      .map((n) => {
        const repo = n.repository ? byKey.get(n.repository.full_name) : undefined;
        return {
          id: n.id,
          unread: n.unread,
          updatedAt: n.updated_at,
          subject: { type: n.subject.type, title: n.subject.title, state: n.subject.state },
          repository: repo
            ? { id: repo.id, tenantId: repo.tenantId, fullName: `${repo.ownerSlug}/${repo.name}` }
            : null,
        };
      });
    return pageResult(items, page, query.limit, result.total);
  }

  async markRead(userId: string, id: number): Promise<void> {
    const instance = await this.git.instance(await this.git.sharedId());
    const auth = await this.git.userAuth(userId, instance);
    await forgejoCall(() => instance.client.markNotificationRead(auth, id));
  }

  async markAllRead(userId: string): Promise<void> {
    const instance = await this.git.instance(await this.git.sharedId());
    const auth = await this.git.userAuth(userId, instance);
    await forgejoCall(() => instance.client.markAllNotificationsRead(auth));
  }
}
