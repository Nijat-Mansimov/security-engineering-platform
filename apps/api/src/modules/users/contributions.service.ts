import { Injectable, NotFoundException } from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';
import { UserKind, UserStatus } from '@sep/database';
import { DatabaseService } from '../../infrastructure/database/database.service';
import { AuthorizationService } from '../authorization/authorization.service';

/** Audited actions that count as contributions (all target a repository). */
export const CONTRIBUTION_ACTIONS = [
  'git.push',
  'repository.created',
  'pull_request.created',
  'pull_request.merged',
  'pull_request.reviewed',
  'issue.created',
] as const;
type ContributionAction = (typeof CONTRIBUTION_ACTIONS)[number];

/** A merge produces a push by the merger; that push is not counted as their commits. */
export const MERGE_PUSH_WINDOW_MS = 2 * 60_000;
const MAX_TENANTS = 200;
const MAX_EVENTS_PER_TENANT = 20_000;
const MAX_ITEMS_PER_MONTH = 25;
const DAY_MS = 86_400_000;

export class RepositoryRefDto {
  @ApiProperty() owner!: string;
  @ApiProperty() name!: string;
}

export class ContributionDayDto {
  @ApiProperty({ example: '2026-11-22', description: 'UTC day' }) date!: string;
  @ApiProperty() count!: number;
}

export class CommitActivityDto {
  @ApiProperty({ type: RepositoryRefDto }) repository!: RepositoryRefDto;
  @ApiProperty() commits!: number;
}

export class ActivityItemDto {
  @ApiProperty({
    enum: [
      'repository_created',
      'pull_request_opened',
      'pull_request_merged',
      'review',
      'issue_opened',
    ],
  })
  kind!:
    | 'repository_created'
    | 'pull_request_opened'
    | 'pull_request_merged'
    | 'review'
    | 'issue_opened';
  @ApiProperty({ type: RepositoryRefDto }) repository!: RepositoryRefDto;
  @ApiProperty({ nullable: true, type: Number, description: 'Pull request / issue number' })
  number!: number | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class ActivityMonthDto {
  @ApiProperty({ example: '2026-11' }) month!: string;
  @ApiProperty({ type: [CommitActivityDto], description: 'Pushed commits per repository' })
  commits!: CommitActivityDto[];
  @ApiProperty({ type: [ActivityItemDto], description: 'Newest first, at most 25' })
  items!: ActivityItemDto[];
}

export class ContributionsDto {
  @ApiProperty({
    example: '2025-11-23',
    description: 'First UTC day (a Sunday unless a calendar year)',
  })
  from!: string;
  @ApiProperty({ example: '2026-11-23', description: 'Last UTC day, inclusive' }) to!: string;
  @ApiProperty({
    nullable: true,
    type: Number,
    description: 'Calendar year, or null for the last year',
  })
  year!: number | null;
  @ApiProperty({ type: [Number], description: 'Selectable years (join year to now), newest first' })
  years!: number[];
  @ApiProperty() total!: number;
  @ApiProperty({ type: [ContributionDayDto], description: 'Days with at least one contribution' })
  days!: ContributionDayDto[];
  @ApiProperty({ type: [ActivityMonthDto], description: 'Newest month first' })
  activity!: ActivityMonthDto[];
}

interface ContributionEvent {
  action: ContributionAction;
  repositoryId: string;
  createdAt: Date;
  metadata: Record<string, unknown>;
}

const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const startOfUtcDay = (d: Date) =>
  new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

/** Last year ending today (starting on a Sunday, like the graph's first column) or a calendar year. */
export function contributionRange(now: Date, year?: number): { from: Date; to: Date } {
  if (year) {
    const from = new Date(Date.UTC(year, 0, 1));
    const yearEnd = new Date(Date.UTC(year + 1, 0, 1) - DAY_MS);
    const today = startOfUtcDay(now);
    return { from, to: yearEnd < today ? yearEnd : today };
  }
  const to = startOfUtcDay(now);
  const back = new Date(to.getTime() - 364 * DAY_MS);
  return { from: new Date(back.getTime() - back.getUTCDay() * DAY_MS), to };
}

/** Weight of one event on the graph; merge pushes are excluded by the caller. */
export function eventWeight(event: ContributionEvent): number {
  if (event.action !== 'git.push') return 1;
  const n = Number(event.metadata.commitCount);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 1000) : 0;
}

/** Drops pushes that are the result of a pull-request merge by the same user. */
export function withoutMergePushes(events: ContributionEvent[]): ContributionEvent[] {
  const merges = events.filter((e) => e.action === 'pull_request.merged');
  return events.filter(
    (e) =>
      e.action !== 'git.push' ||
      !merges.some(
        (m) =>
          m.repositoryId === e.repositoryId &&
          e.createdAt.getTime() >= m.createdAt.getTime() - 5_000 &&
          e.createdAt.getTime() <= m.createdAt.getTime() + MERGE_PUSH_WINDOW_MS,
      ),
  );
}

const ITEM_KIND: Partial<Record<ContributionAction, ActivityItemDto['kind']>> = {
  'repository.created': 'repository_created',
  'pull_request.created': 'pull_request_opened',
  'pull_request.merged': 'pull_request_merged',
  'pull_request.reviewed': 'review',
  'issue.created': 'issue_opened',
};

export function summarize(
  events: ContributionEvent[],
  repositories: Map<string, RepositoryRefDto>,
): Pick<ContributionsDto, 'total' | 'days' | 'activity'> {
  const days = new Map<string, number>();
  const months = new Map<string, { commits: Map<string, number>; items: ActivityItemDto[] }>();
  let total = 0;
  for (const event of events) {
    const repository = repositories.get(event.repositoryId);
    if (!repository) continue;
    const weight = eventWeight(event);
    if (weight === 0) continue;
    total += weight;
    const day = isoDay(event.createdAt);
    days.set(day, (days.get(day) ?? 0) + weight);
    const key = day.slice(0, 7);
    const month = months.get(key) ?? {
      commits: new Map<string, number>(),
      items: [] as ActivityItemDto[],
    };
    months.set(key, month);
    if (event.action === 'git.push') {
      month.commits.set(event.repositoryId, (month.commits.get(event.repositoryId) ?? 0) + weight);
    } else {
      const n = Number(event.metadata.number);
      month.items.push({
        kind: ITEM_KIND[event.action]!,
        repository,
        number: Number.isInteger(n) && n > 0 ? n : null,
        createdAt: event.createdAt.toISOString(),
      });
    }
  }
  return {
    total,
    days: [...days]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, count]) => ({ date, count })),
    activity: [...months]
      .sort(([a], [b]) => b.localeCompare(a))
      .map(([month, m]) => ({
        month,
        commits: [...m.commits]
          .map(([id, commits]) => ({ repository: repositories.get(id)!, commits }))
          .sort((a, b) => b.commits - a.commits),
        items: m.items
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          .slice(0, MAX_ITEMS_PER_MONTH),
      })),
  };
}

/**
 * Contribution graph and activity of a user, as seen by a viewer: built from
 * the audit log of every workspace the user belongs to, restricted to
 * repositories the VIEWER may read (public ones, or by RBAC as a member).
 * Nothing about other repositories — not even a count — is returned.
 */
@Injectable()
export class ContributionsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly authorization: AuthorizationService,
  ) {}

  async forUser(
    viewerId: string,
    username: string,
    year?: number,
    now = new Date(),
  ): Promise<ContributionsDto> {
    const user = await this.db.global.user.findFirst({
      where: { username: username.toLowerCase(), status: UserStatus.ACTIVE, kind: UserKind.HUMAN },
      select: { id: true, createdAt: true },
    });
    if (!user) throw new NotFoundException();
    const { from, to } = contributionRange(now, year);
    const until = new Date(to.getTime() + DAY_MS);

    const tenants = await this.db.global.$queryRaw<{ tenant_id: string }[]>`
      SELECT tenant_id FROM app_user_tenant_ids(${user.id}::uuid)`;
    const events: ContributionEvent[] = [];
    const repositories = new Map<string, RepositoryRefDto>();
    for (const { tenant_id: tenantId } of tenants.slice(0, MAX_TENANTS)) {
      const readable = await this.authorization.readableRepositoryIds(viewerId, tenantId);
      if (readable.length === 0) continue;
      await this.db.tenant(tenantId, viewerId, async (tx) => {
        const rows = await tx.auditLog.findMany({
          where: {
            tenantId,
            actorUserId: user.id,
            action: { in: [...CONTRIBUTION_ACTIONS] },
            targetType: 'repository',
            targetId: { in: readable },
            createdAt: { gte: from, lt: until },
          },
          select: { action: true, targetId: true, metadata: true, createdAt: true },
          orderBy: { createdAt: 'asc' },
          take: MAX_EVENTS_PER_TENANT,
        });
        if (rows.length === 0) return;
        const ids = [...new Set(rows.map((r) => r.targetId!))];
        const repos = await tx.repository.findMany({
          where: { id: { in: ids } },
          select: { id: true, ownerSlug: true, name: true },
        });
        for (const r of repos) repositories.set(r.id, { owner: r.ownerSlug, name: r.name });
        for (const r of rows) {
          events.push({
            action: r.action as ContributionAction,
            repositoryId: r.targetId!,
            createdAt: r.createdAt,
            metadata: (r.metadata ?? {}) as Record<string, unknown>,
          });
        }
      });
    }

    const joined = user.createdAt.getUTCFullYear();
    const current = now.getUTCFullYear();
    return {
      from: isoDay(from),
      to: isoDay(to),
      year: year ?? null,
      years: Array.from({ length: current - joined + 1 }, (_, i) => current - i),
      ...summarize(withoutMergePushes(events), repositories),
    };
  }
}
