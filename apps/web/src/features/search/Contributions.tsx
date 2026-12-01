import {
  CodeReviewIcon,
  GitMergeIcon,
  GitPullRequestIcon,
  IssueOpenedIcon,
  RepoIcon,
  RepoPushIcon,
  type Icon,
} from '@primer/octicons-react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { clsx } from 'clsx';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { ErrorState, SkeletonRows } from '@/components/ui/Feedback';
import type {
  ContributionActivityItemDto,
  ContributionActivityMonthDto,
  ContributionsDto,
  RepositoryRefDto,
} from '@/lib/api/types';
import { useAuth } from '@/lib/auth/AuthProvider';
import { buildGraph, formatContributionDay, formatMonth } from '@/lib/contributions';

const LEVEL_BG = [
  'var(--bg-subtle)',
  'color-mix(in srgb, var(--brand) 32%, var(--bg-subtle))',
  'color-mix(in srgb, var(--brand) 55%, var(--bg-subtle))',
  'color-mix(in srgb, var(--brand) 78%, var(--bg-subtle))',
  'var(--brand)',
];
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const repoPath = (r: RepositoryRefDto) => `/${r.owner}/${r.name}`;

/* ---------------------------------- Graph --------------------------------- */

function Graph({ data }: { data: ContributionsDto }) {
  const layout = useMemo(() => buildGraph(data.from, data.to, data.days), [data]);
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const columns = layout.weeks.length;
  // On narrow screens the graph scrolls; start at the most recent weeks.
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [layout]);
  return (
    <div ref={boxRef} className="box relative p-4" style={{ overflow: 'visible' }}>
      <div ref={scrollRef} className="overflow-x-auto pb-1" onMouseLeave={() => setTip(null)}>
        <div className="relative grid grid-cols-[28px_1fr] gap-x-1" style={{ minWidth: 28 + columns * 11 }}>
          <span />
          <div className="relative mb-1.5 h-4 text-xs text-muted" aria-hidden>
            {layout.months.map((m) => (
              <span
                key={`${m.column}-${m.label}`}
                className="absolute"
                style={{ left: `${(m.column / columns) * 100}%` }}
              >
                {m.label}
              </span>
            ))}
          </div>
          <div className="grid grid-rows-7 gap-[3px] text-[11px] leading-none text-muted" aria-hidden>
            {['', 'Mon', '', 'Wed', '', 'Fri', ''].map((d, i) => (
              <span key={i} className="flex items-center">
                {d}
              </span>
            ))}
          </div>
          <div
            role="img"
            aria-label={`${plural(data.total, 'contribution')} between ${formatContributionDay(data.from)} and ${formatContributionDay(data.to)}`}
            className="grid grid-flow-col grid-rows-7 gap-[3px]"
            style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
          >
            {layout.weeks.flatMap((week, w) =>
              week.map((cell, d) =>
                cell ? (
                  <span
                    key={`${w}-${d}`}
                    data-date={cell.date}
                    data-level={cell.level}
                    className="block aspect-square rounded-[3px] outline outline-1 -outline-offset-1 outline-[color-mix(in_srgb,var(--fg-default)_6%,transparent)]"
                    style={{ background: LEVEL_BG[cell.level] }}
                    onMouseEnter={(e) => {
                      const box = boxRef.current?.getBoundingClientRect();
                      const r = e.currentTarget.getBoundingClientRect();
                      if (!box) return;
                      setTip({
                        text: `${cell.count ? plural(cell.count, 'contribution') : 'No contributions'} on ${formatContributionDay(cell.date)}`,
                        x: Math.min(Math.max(r.left - box.left + r.width / 2, 110), box.width - 110),
                        y: r.top - box.top,
                      });
                    }}
                  />
                ) : (
                  <span key={`${w}-${d}`} className="block aspect-square" />
                ),
              ),
            )}
          </div>
        </div>
      </div>
      {tip && (
        <div
          role="tooltip"
          className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-full whitespace-nowrap rounded-md bg-emphasis px-2 py-1 text-xs font-medium text-on-emphasis shadow-overlay"
          style={{ left: tip.x, top: tip.y - 6 }}
        >
          {tip.text}
        </div>
      )}
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
        <span>Counts pushed commits, new repositories, pull requests, reviews and issues.</span>
        <span className="flex items-center gap-1" aria-hidden>
          Less
          {LEVEL_BG.map((bg, i) => (
            <span
              key={i}
              className="inline-block h-[11px] w-[11px] rounded-[3px]"
              style={{ background: bg }}
            />
          ))}
          More
        </span>
      </div>
    </div>
  );
}

/* --------------------------------- Activity -------------------------------- */

const KIND: Record<
  ContributionActivityItemDto['kind'],
  { icon: Icon; title: (n: number, repos: number) => string; numbered: 'pulls' | 'issues' | null }
> = {
  repository_created: {
    icon: RepoIcon,
    title: (n) => `Created ${plural(n, 'repository', 'repositories')}`,
    numbered: null,
  },
  pull_request_opened: {
    icon: GitPullRequestIcon,
    title: (n, r) => `Opened ${plural(n, 'pull request')} in ${plural(r, 'repository', 'repositories')}`,
    numbered: 'pulls',
  },
  pull_request_merged: {
    icon: GitMergeIcon,
    title: (n, r) => `Merged ${plural(n, 'pull request')} in ${plural(r, 'repository', 'repositories')}`,
    numbered: 'pulls',
  },
  review: {
    icon: CodeReviewIcon,
    title: (n, r) => `Reviewed ${plural(n, 'pull request')} in ${plural(r, 'repository', 'repositories')}`,
    numbered: 'pulls',
  },
  issue_opened: {
    icon: IssueOpenedIcon,
    title: (n, r) => `Opened ${plural(n, 'issue')} in ${plural(r, 'repository', 'repositories')}`,
    numbered: 'issues',
  },
};
const KIND_ORDER = Object.keys(KIND) as ContributionActivityItemDto['kind'][];

function TimelineEntry({ icon: I, title, children }: { icon: Icon; title: string; children: ReactNode }) {
  return (
    <li className="relative pb-6 pl-11">
      <span className="absolute left-0 top-0 flex h-8 w-8 items-center justify-center rounded-full border border-default bg-subtle text-muted">
        <I size={16} />
      </span>
      <p className="pt-1 font-semibold">{title}</p>
      <div className="mt-2 space-y-2 text-sm">{children}</div>
    </li>
  );
}

function Month({ month }: { month: ContributionActivityMonthDto }) {
  const { name, year } = formatMonth(month.month);
  const commitTotal = month.commits.reduce((s, c) => s + c.commits, 0);
  const maxCommits = Math.max(1, ...month.commits.map((c) => c.commits));
  return (
    <section aria-label={`${name} ${year}`}>
      <h3 className="mb-4 flex items-center gap-3 text-sm font-semibold">
        <span>
          {name} <span className="font-normal text-muted">{year}</span>
        </span>
        <span className="h-px flex-1 bg-[var(--border-default)]" />
      </h3>
      <ol className="relative ml-1 before:absolute before:bottom-6 before:left-4 before:top-8 before:w-0.5 before:bg-[var(--border-default)]">
        {month.commits.length > 0 && (
          <TimelineEntry
            icon={RepoPushIcon}
            title={`Created ${plural(commitTotal, 'commit')} in ${plural(month.commits.length, 'repository', 'repositories')}`}
          >
            {month.commits.map((c) => (
              <div key={repoPath(c.repository)} className="flex items-center gap-3">
                <Link to={repoPath(c.repository)} className="link truncate">
                  {c.repository.owner}/{c.repository.name}
                </Link>
                <Link
                  to={`${repoPath(c.repository)}/commits`}
                  className="shrink-0 text-muted hover:text-brand-fg"
                >
                  {plural(c.commits, 'commit')}
                </Link>
                <span
                  className="ml-auto hidden h-2 w-40 overflow-hidden rounded-full bg-subtle sm:block"
                  aria-hidden
                >
                  <span
                    className="block h-full rounded-full bg-brand"
                    style={{ width: `${(c.commits / maxCommits) * 100}%` }}
                  />
                </span>
              </div>
            ))}
          </TimelineEntry>
        )}
        {KIND_ORDER.map((kind) => {
          const items = month.items.filter((i) => i.kind === kind);
          if (items.length === 0) return null;
          const meta = KIND[kind];
          const byRepo = new Map<string, ContributionActivityItemDto[]>();
          for (const i of items)
            byRepo.set(repoPath(i.repository), [...(byRepo.get(repoPath(i.repository)) ?? []), i]);
          return (
            <TimelineEntry key={kind} icon={meta.icon} title={meta.title(items.length, byRepo.size)}>
              {[...byRepo].map(([path, list]) => (
                <div key={path} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <Link to={path} className="link">
                    {path.slice(1)}
                  </Link>
                  {meta.numbered &&
                    list
                      .filter((i) => i.number)
                      .map((i) => (
                        <Link
                          key={`${i.number}-${i.createdAt}`}
                          to={`${path}/${meta.numbered}/${i.number}`}
                          className="text-muted hover:text-brand-fg"
                        >
                          #{i.number}
                        </Link>
                      ))}
                  <span className="ml-auto text-xs text-muted">
                    {formatContributionDay(list[0]!.createdAt.slice(0, 10))}
                  </span>
                </div>
              ))}
            </TimelineEntry>
          );
        })}
      </ol>
    </section>
  );
}

/* --------------------------------- Section --------------------------------- */

/** GitHub-style contribution graph, year switcher and activity timeline for a profile. */
export function ContributionsSection({ username }: { username: string }) {
  const { api } = useAuth();
  const [year, setYear] = useState<number | undefined>(undefined);
  const [shown, setShown] = useState(2);
  const query = useQuery({
    queryKey: ['user-contributions', username, year ?? 'last'],
    queryFn: () => api.getUserContributions(username, year),
    placeholderData: keepPreviousData,
  });
  const data = query.data;
  const years = data?.years ?? [];

  return (
    <section aria-labelledby="contributions-heading" className="mt-8">
      <div className="grid gap-4 lg:grid-cols-[1fr_120px]">
        <div className="min-w-0">
          <h2 id="contributions-heading" className="mb-3 text-base font-semibold">
            {data
              ? `${plural(data.total, 'contribution')} ${data.year ? `in ${data.year}` : 'in the last year'}`
              : 'Contributions'}
          </h2>
          {query.isPending ? (
            <SkeletonRows rows={3} />
          ) : query.error ? (
            <ErrorState error={query.error} />
          ) : (
            <div className={clsx(query.isFetching && 'opacity-60 transition-opacity')}>
              <Graph data={data!} />
            </div>
          )}
        </div>
        {years.length > 0 && (
          <nav aria-label="Contribution year" className="flex gap-1 overflow-x-auto lg:mt-8 lg:flex-col">
            {[undefined, ...years].map((y) => (
              <button
                key={y ?? 'last'}
                type="button"
                onClick={() => {
                  setYear(y);
                  setShown(2);
                }}
                aria-pressed={year === y}
                className={clsx(
                  'shrink-0 rounded-md px-3 py-1.5 text-left text-sm',
                  year === y
                    ? 'bg-brand font-semibold text-on-emphasis'
                    : 'text-muted hover:bg-subtle hover:text-fg',
                )}
              >
                {y ?? 'Last year'}
              </button>
            ))}
          </nav>
        )}
      </div>

      {data && (
        <div className="mt-8 lg:mr-[136px]">
          <h2 className="mb-4 text-base font-semibold">Contribution activity</h2>
          {data.activity.length === 0 ? (
            <p className="box p-6 text-center text-sm text-muted">
              No activity in repositories you can see for this period.
            </p>
          ) : (
            <div className="space-y-2">
              {data.activity.slice(0, shown).map((m) => (
                <Month key={m.month} month={m} />
              ))}
              {shown < data.activity.length && (
                <button
                  type="button"
                  onClick={() => setShown((n) => n + 3)}
                  className="box w-full py-2.5 text-sm font-semibold text-brand-fg hover:bg-subtle"
                >
                  Show more activity
                </button>
              )}
            </div>
          )}
          <p className="mt-6 text-xs text-muted">
            Only activity in repositories you have access to is shown. Times are in UTC.
          </p>
        </div>
      )}
    </section>
  );
}
