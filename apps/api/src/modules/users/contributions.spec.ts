import { NotFoundException } from '@nestjs/common';
import {
  contributionRange,
  ContributionsService,
  summarize,
  withoutMergePushes,
} from './contributions.service';

const at = (iso: string) => new Date(iso);

describe('contributionRange', () => {
  it('covers the last year starting on a Sunday', () => {
    const { from, to } = contributionRange(at('2026-11-23T15:00:00Z'));
    expect(to.toISOString()).toBe('2026-11-23T00:00:00.000Z');
    expect(from.getUTCDay()).toBe(0);
    expect((to.getTime() - from.getTime()) / 86_400_000).toBeGreaterThanOrEqual(364);
    expect((to.getTime() - from.getTime()) / 86_400_000).toBeLessThan(371);
  });

  it('clamps the current calendar year to today', () => {
    expect(contributionRange(at('2026-11-23T15:00:00Z'), 2026).to.toISOString()).toBe(
      '2026-11-23T00:00:00.000Z',
    );
    expect(contributionRange(at('2026-11-23T15:00:00Z'), 2025).to.toISOString()).toBe(
      '2025-12-31T00:00:00.000Z',
    );
  });
});

describe('summarize', () => {
  const repos = new Map([
    ['r1', { owner: 'demo', name: 'windows-detections' }],
    ['r2', { owner: 'demo', name: 'salam' }],
  ]);
  const ev = (
    action: string,
    repositoryId: string,
    createdAt: string,
    metadata: Record<string, unknown> = {},
  ) => ({
    action: action as never,
    repositoryId,
    createdAt: at(createdAt),
    metadata,
  });

  it('weights pushes by commit count and groups activity by month', () => {
    const out = summarize(
      [
        ev('git.push', 'r1', '2026-10-30T10:00:00Z', { commitCount: 3 }),
        ev('git.push', 'r1', '2026-11-02T10:00:00Z', { commitCount: 2 }),
        ev('git.push', 'r2', '2026-11-02T11:00:00Z', { commitCount: 0 }),
        ev('repository.created', 'r2', '2026-11-03T10:00:00Z'),
        ev('pull_request.created', 'r1', '2026-11-04T10:00:00Z', { number: 6 }),
        ev('git.push', 'gone', '2026-11-04T10:00:00Z', { commitCount: 9 }),
      ],
      repos,
    );
    expect(out.total).toBe(7);
    expect(out.days).toEqual([
      { date: '2026-10-30', count: 3 },
      { date: '2026-11-02', count: 2 },
      { date: '2026-11-03', count: 1 },
      { date: '2026-11-04', count: 1 },
    ]);
    expect(out.activity.map((m) => m.month)).toEqual(['2026-11', '2026-10']);
    expect(out.activity[0]!.commits).toEqual([{ repository: repos.get('r1'), commits: 2 }]);
    expect(out.activity[0]!.items.map((i) => [i.kind, i.number])).toEqual([
      ['pull_request_opened', 6],
      ['repository_created', null],
    ]);
  });

  it('does not count the push produced by merging a pull request', () => {
    const events = [
      ev('pull_request.merged', 'r1', '2026-11-04T10:00:00Z', { number: 6 }),
      ev('git.push', 'r1', '2026-11-04T10:00:03Z', { commitCount: 5 }),
      ev('git.push', 'r1', '2026-11-04T12:00:00Z', { commitCount: 1 }),
      ev('git.push', 'r2', '2026-11-04T10:00:03Z', { commitCount: 1 }),
    ];
    expect(withoutMergePushes(events).map((e) => e.metadata.commitCount ?? 'merge')).toEqual([
      'merge',
      1,
      1,
    ]);
  });
});

describe('ContributionsService.forUser', () => {
  function setup(readable: Record<string, string[]>) {
    const auditLog = { findMany: jest.fn().mockResolvedValue([]) };
    const repository = { findMany: jest.fn().mockResolvedValue([]) };
    const tx = { auditLog, repository };
    const db = {
      global: {
        user: {
          findFirst: jest
            .fn()
            .mockResolvedValue({ id: 'target', createdAt: at('2024-05-01T00:00:00Z') }),
        },
        $queryRaw: jest.fn().mockResolvedValue([{ tenant_id: 't1' }, { tenant_id: 't2' }]),
      },
      tenant: jest.fn((_t: string, _u: string, fn: (t: typeof tx) => unknown) => fn(tx)),
    };
    const authorization = {
      readableRepositoryIds: jest.fn((_v: string, t: string) => Promise.resolve(readable[t] ?? [])),
    };
    return {
      svc: new ContributionsService(db as never, authorization as never),
      db,
      auditLog,
      authorization,
    };
  }

  it('queries only repositories the viewer can read, per workspace', async () => {
    const { svc, db, auditLog, authorization } = setup({ t1: ['r1'], t2: [] });
    const out = await svc.forUser('viewer', 'Demo', undefined, at('2026-11-23T12:00:00Z'));
    expect(authorization.readableRepositoryIds).toHaveBeenCalledWith('viewer', 't1');
    expect(db.tenant).toHaveBeenCalledTimes(1);
    expect(auditLog.findMany.mock.calls[0][0].where).toMatchObject({
      tenantId: 't1',
      actorUserId: 'target',
      targetType: 'repository',
      targetId: { in: ['r1'] },
    });
    expect(out).toMatchObject({
      total: 0,
      days: [],
      activity: [],
      year: null,
      years: [2026, 2025, 2024],
    });
  });

  it('404s for unknown users', async () => {
    const { svc, db } = setup({});
    db.global.user.findFirst.mockResolvedValue(null);
    await expect(svc.forUser('viewer', 'nobody')).rejects.toBeInstanceOf(NotFoundException);
  });
});
