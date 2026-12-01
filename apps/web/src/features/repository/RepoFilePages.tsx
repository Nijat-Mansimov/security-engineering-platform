import {
  BookIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FileDirectoryFillIcon,
  FileIcon,
  FileSubmoduleIcon,
  GitCommitIcon,
  PencilIcon,
  ShieldCheckIcon,
  TrashIcon,
} from '@primer/octicons-react';
import { useQuery } from '@tanstack/react-query';
import { clsx } from 'clsx';
import { Fragment, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { ButtonLink } from '@/components/ui/Button';
import { Avatar, Box, Label, RelativeTime } from '@/components/ui/Display';
import { Blankslate, CopyButton, ErrorState, Flash, SkeletonRows } from '@/components/ui/Feedback';
import { Markdown } from '@/components/ui/Markdown';
import type { TreeEntryDto } from '@/lib/api/types';
import { useAuth } from '@/lib/auth/AuthProvider';
import { parseDiff, type DiffFile } from '@/lib/diff';
import { formatBytes, pluralize, shortSha } from '@/lib/format';
import { FileBrowserLayout } from './RepoFileBrowser';
import { useRepo } from './useRepository';

/** Query string that keeps a non-default ref. */
export function refQuery(ref: string, defaultBranch: string): string {
  return ref === defaultBranch ? '' : `?ref=${encodeURIComponent(ref)}`;
}

const encodePath = (path: string) => path.split('/').map(encodeURIComponent).join('/');

/* ------------------------------- Breadcrumbs ------------------------------ */

function PathBreadcrumbs({ path, refQs, file }: { path: string; refQs: string; file?: boolean }) {
  const { repository } = useRepo();
  const parts = path ? path.split('/') : [];
  const base = `/${repository.owner}/${repository.name}`;
  return (
    <nav aria-label="Path" className="flex min-w-0 flex-wrap items-center gap-1 text-[15px]">
      <Link to={`${base}${refQs}`} className="font-semibold text-brand-fg hover:underline">
        {repository.name}
      </Link>
      {parts.map((part, i) => {
        const sub = parts.slice(0, i + 1).join('/');
        const last = i === parts.length - 1;
        return (
          <Fragment key={sub}>
            <span className="text-muted">/</span>
            {last ? (
              <span className="font-semibold" aria-current="page">
                {part}
              </span>
            ) : (
              <Link to={`${base}/tree/${encodePath(sub)}${refQs}`} className="text-brand-fg hover:underline">
                {part}
              </Link>
            )}
          </Fragment>
        );
      })}
      {file === false && parts.length > 0 && <span className="text-muted">/</span>}
    </nav>
  );
}

/* -------------------------------- File table ------------------------------ */

function EntryIcon({ type }: { type: TreeEntryDto['type'] }) {
  if (type === 'dir') return <FileDirectoryFillIcon size={16} className="text-brand-fg" />;
  if (type === 'submodule') return <FileSubmoduleIcon size={16} className="text-muted" />;
  return <FileIcon size={16} className="text-muted" />;
}

/** One directory level: folders first, last commit per entry. */
export function FileTable({
  path,
  refName,
  header,
}: {
  path: string;
  refName: string;
  header?: React.ReactNode;
}) {
  const { repository, t, r } = useRepo();
  const { api } = useAuth();
  const refQs = refQuery(refName, repository.defaultBranch);
  const base = `/${repository.owner}/${repository.name}`;
  const tree = useQuery({
    queryKey: ['tree', r, refName, path],
    queryFn: () => api.getTree(t, r, { ref: refName, path: path || undefined }),
  });
  if (tree.isPending) return <SkeletonRows rows={5} />;
  if (tree.error) return <ErrorState error={tree.error} />;
  const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
  return (
    <>
      <Box header={header}>
        <table className="w-full text-sm">
          <caption className="sr-only">Files in {path || 'the repository root'}</caption>
          <thead className="bg-subtle text-left text-xs font-semibold text-muted">
            <tr>
              <th scope="col" className="w-[40%] px-4 py-2.5 font-semibold">
                Name
              </th>
              <th scope="col" className="hidden px-4 py-2.5 font-semibold md:table-cell">
                Last commit message
              </th>
              <th scope="col" className="w-36 px-4 py-2.5 text-right font-semibold">
                Last commit date
              </th>
            </tr>
          </thead>
          <tbody>
            {path && (
              <tr className="border-t border-default hover:bg-subtle">
                <td className="px-4 py-2" colSpan={3}>
                  <Link
                    to={parent ? `${base}/tree/${encodePath(parent)}${refQs}` : `${base}${refQs}`}
                    className="flex items-center gap-2 font-mono text-muted hover:text-brand-fg"
                    aria-label="Parent directory"
                  >
                    <FileDirectoryFillIcon size={16} className="text-brand-fg" />
                    ..
                  </Link>
                </td>
              </tr>
            )}
            {tree.data.entries.map((e) => (
              <tr key={e.path} className="border-t border-default hover:bg-subtle">
                <td className="w-[40%] max-w-0 px-4 py-2">
                  <span className="flex min-w-0 items-center gap-2">
                    <EntryIcon type={e.type} />
                    {e.type === 'submodule' ? (
                      <span className="truncate">{e.name}</span>
                    ) : (
                      <Link
                        to={`${base}/${e.type === 'dir' ? 'tree' : 'blob'}/${encodePath(e.path)}${refQs}`}
                        className="truncate hover:text-brand-fg hover:underline"
                      >
                        {e.name}
                      </Link>
                    )}
                  </span>
                </td>
                <td className="hidden max-w-0 px-4 py-2 text-muted md:table-cell">
                  {e.lastCommit && (
                    <Link
                      to={`${base}/commit/${e.lastCommit.sha}`}
                      className="block truncate hover:text-brand-fg hover:underline"
                    >
                      {e.lastCommit.message || shortSha(e.lastCommit.sha)}
                    </Link>
                  )}
                </td>
                <td className="w-28 whitespace-nowrap px-4 py-2 text-right text-muted">
                  {e.lastCommit?.committedAt && <RelativeTime iso={e.lastCommit.committedAt} />}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {tree.data.entries.length === 0 && (
          <Blankslate icon={FileDirectoryFillIcon} title="This directory is empty" />
        )}
      </Box>
      <Readme entries={tree.data.entries} refName={refName} />
    </>
  );
}

/** Renders README.md (or README) of a directory below its file table. */
function Readme({ entries, refName }: { entries: TreeEntryDto[]; refName: string }) {
  const { t, r } = useRepo();
  const { api } = useAuth();
  const readme = entries.find((e) => e.type === 'file' && /^readme(\.md|\.markdown|\.txt)?$/i.test(e.name));
  const blob = useQuery({
    queryKey: ['blob', r, refName, readme?.path],
    queryFn: () => api.getBlob(t, r, { ref: refName, path: readme!.path }),
    enabled: !!readme,
  });
  if (!readme) return null;
  return (
    <Box
      className="mt-4"
      header={
        <span className="flex items-center gap-2 font-semibold">
          <BookIcon size={16} /> {readme.name}
        </span>
      }
    >
      <div className="p-6">
        {blob.isPending ? (
          <SkeletonRows rows={3} />
        ) : blob.error ? (
          <ErrorState error={blob.error} />
        ) : blob.data.content === null ? (
          <p className="text-muted">This file is too large to display.</p>
        ) : /\.(md|markdown)$/i.test(readme.name) ? (
          <Markdown source={blob.data.content} />
        ) : (
          <pre className="whitespace-pre-wrap font-mono text-[13px]">{blob.data.content}</pre>
        )}
      </div>
    </Box>
  );
}

/* --------------------------------- Pages ---------------------------------- */

/** `/:owner/:repo/tree/<path>?ref=` */
export function TreePage() {
  const { repository } = useRepo();
  const path = useParams()['*'] ?? '';
  const [params] = useSearchParams();
  const ref = params.get('ref') ?? repository.defaultBranch;
  const refQs = refQuery(ref, repository.defaultBranch);
  return (
    <FileBrowserLayout
      kind="tree"
      path={path}
      refName={ref}
      breadcrumbs={<PathBreadcrumbs path={path} refQs={refQs} file={false} />}
    >
      <FileTable path={path} refName={ref} />
    </FileBrowserLayout>
  );
}

/** `/:owner/:repo/blob/<path>?ref=` */
export function BlobPage() {
  const { repository, t, r, canWrite } = useRepo();
  const { api } = useAuth();
  const path = useParams()['*'] ?? '';
  const [params] = useSearchParams();
  const ref = params.get('ref') ?? repository.defaultBranch;
  const refQs = refQuery(ref, repository.defaultBranch);
  const [view, setView] = useState<'preview' | 'code'>('preview');
  const blob = useQuery({
    queryKey: ['blob', r, ref, path],
    queryFn: () => api.getBlob(t, r, { ref, path }),
  });
  // Link a rule file to its indexed rule (default branch only: the index follows it).
  const rule = useQuery({
    queryKey: ['rule-by-path', r, path],
    queryFn: async () => {
      const page = await api.listRepoRules(t, r, { limit: 100 });
      return page.items.find((x) => x.path === path) ?? null;
    },
    enabled: ref === repository.defaultBranch && /\.ya?ml$/i.test(path),
  });
  const lines = useMemo(() => (blob.data?.content ?? '').replace(/\n$/, '').split('\n'), [blob.data]);
  const markdown = /\.(md|markdown)$/i.test(path);
  const base = `/${repository.owner}/${repository.name}`;
  return (
    <FileBrowserLayout
      kind="blob"
      path={path}
      refName={ref}
      sha={blob.data?.lastCommit?.sha}
      breadcrumbs={<PathBreadcrumbs path={path} refQs={refQs} />}
    >
      {blob.isPending ? (
        <SkeletonRows rows={8} />
      ) : blob.error ? (
        <ErrorState error={blob.error} />
      ) : (
        <>
          {rule.data && (
            <Flash variant="info" className="mb-4">
              <span className="flex flex-wrap items-center gap-2">
                <ShieldCheckIcon size={16} /> This file is the indexed rule <strong>{rule.data.name}</strong>.
                <ButtonLink to={`${base}/rules/${rule.data.id}`} size="sm" className="ml-auto">
                  View rule
                </ButtonLink>
              </span>
            </Flash>
          )}
          <Box
            header={
              <div className="flex flex-1 flex-wrap items-center gap-3 text-xs text-muted">
                {markdown && blob.data.content !== null && (
                  <span className="inline-flex overflow-hidden rounded-md border border-default">
                    {(['preview', 'code'] as const).map((v) => (
                      <button
                        key={v}
                        type="button"
                        onClick={() => setView(v)}
                        aria-pressed={view === v}
                        className={clsx(
                          'px-3 py-1 font-semibold capitalize',
                          view === v ? 'bg-surface text-fg' : 'hover:bg-subtle',
                        )}
                      >
                        {v}
                      </button>
                    ))}
                  </span>
                )}
                {blob.data.content !== null && <span>{pluralize(lines.length, 'line')}</span>}
                <span>{formatBytes(blob.data.size)}</span>
                <span className="ml-auto flex items-center gap-1">
                  {blob.data.content !== null && (
                    <CopyButton value={blob.data.content} label="Copy file contents" />
                  )}
                  {canWrite && blob.data.content !== null && (
                    <Link
                      to={`${base}/edit/${encodePath(path)}${refQs}`}
                      aria-label="Edit this file"
                      title="Edit this file"
                      className="rounded-md p-1.5 text-muted hover:bg-subtle hover:text-fg"
                    >
                      <PencilIcon size={16} />
                    </Link>
                  )}
                  {canWrite && (
                    <Link
                      to={`${base}/delete/${encodePath(path)}${refQs}`}
                      aria-label="Delete this file"
                      title="Delete this file"
                      className="rounded-md p-1.5 text-muted hover:bg-danger-subtle hover:text-danger"
                    >
                      <TrashIcon size={16} />
                    </Link>
                  )}
                </span>
              </div>
            }
          >
            {blob.data.binary ? (
              <Blankslate icon={FileIcon} title="Binary file">
                Binary files are not displayed.
              </Blankslate>
            ) : blob.data.tooLarge || blob.data.content === null ? (
              <Blankslate icon={FileIcon} title="File too large to display">
                Files larger than 1 MiB are not shown in the browser; clone the repository to read it.
              </Blankslate>
            ) : markdown && view === 'preview' ? (
              <div className="p-6">
                <Markdown source={blob.data.content} />
              </div>
            ) : (
              <CodeLines lines={lines} />
            )}
          </Box>
        </>
      )}
    </FileBrowserLayout>
  );
}

function CodeLines({ lines }: { lines: string[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full font-mono text-[12.5px] leading-5">
        <tbody>
          {lines.map((line, i) => (
            <tr key={i} id={`L${i + 1}`} className="hover:bg-subtle">
              <td className="w-12 select-none px-3 text-right align-top text-muted">
                <a href={`#L${i + 1}`} className="hover:text-fg">
                  {i + 1}
                </a>
              </td>
              <td className="whitespace-pre px-3">{line || ' '}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** `/:owner/:repo/commit/:sha` */
export function CommitDetailPage() {
  const { repository, t, r } = useRepo();
  const { api } = useAuth();
  const { sha = '' } = useParams();
  const commit = useQuery({ queryKey: ['commit', r, sha], queryFn: () => api.getCommit(t, r, sha) });
  const base = `/${repository.owner}/${repository.name}`;
  if (commit.isPending)
    return (
      <div className="container-app py-6">
        <SkeletonRows rows={8} />
      </div>
    );
  if (commit.error)
    return (
      <div className="container-app py-6">
        <ErrorState error={commit.error} />
      </div>
    );
  const c = commit.data;
  const [title, ...rest] = c.message.split('\n');
  const body = rest.join('\n').trim();
  return (
    <div className="container-app py-6">
      <Box className="mb-6">
        <div className="space-y-3 p-4">
          <h1 className="text-xl font-semibold">{title}</h1>
          {body && <pre className="whitespace-pre-wrap font-sans text-sm text-muted">{body}</pre>}
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t border-default bg-subtle px-4 py-3 text-sm">
          <Avatar name={c.author?.username ?? c.authorName} size={20} />
          <strong>{c.author?.username ?? c.authorName}</strong>
          <span className="text-muted">
            committed <RelativeTime iso={c.authoredAt} />
          </span>
          <span className="ml-auto flex flex-wrap items-center gap-3 text-xs text-muted">
            {c.parents.length > 0 && (
              <span>
                {pluralize(c.parents.length, 'parent')}{' '}
                {c.parents.map((p, i) => (
                  <Fragment key={p}>
                    {i > 0 && ' + '}
                    <Link
                      to={`${base}/commit/${p}`}
                      className="font-mono hover:text-brand-fg hover:underline"
                    >
                      {shortSha(p)}
                    </Link>
                  </Fragment>
                ))}
              </span>
            )}
            <span className="inline-flex items-center gap-1">
              commit <code className="font-mono text-fg">{shortSha(c.sha)}</code>
              <CopyButton value={c.sha} label="Copy full SHA" />
            </span>
          </span>
        </div>
      </Box>
      <p className="mb-3 text-sm">
        Showing <strong>{pluralize(c.files.length, 'changed file')}</strong> with{' '}
        <strong className="text-success">{pluralize(c.additions, 'addition')}</strong> and{' '}
        <strong className="text-danger">{pluralize(c.deletions, 'deletion')}</strong>.
      </p>
      <DiffView diff={c.diff} truncated={c.diffTruncated} />
    </div>
  );
}

/* ---------------------------------- Diff ---------------------------------- */

const STATUS_TONE = { added: 'success', deleted: 'danger', renamed: 'accent', modified: 'neutral' } as const;

/** File-by-file unified diff with line numbers; files can be collapsed. */
export function DiffView({
  diff,
  truncated,
  footer,
}: {
  diff: string;
  truncated: boolean;
  /** Extra content under each file (e.g. a review comment box). */
  footer?: (file: DiffFile) => React.ReactNode;
}) {
  const files = useMemo(() => parseDiff(diff), [diff]);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  if (files.length === 0)
    return (
      <Box>
        <Blankslate icon={GitCommitIcon} title="No file changes" />
      </Box>
    );
  return (
    <div className="space-y-4">
      {truncated && (
        <Flash variant="warning">
          The diff is larger than 2 MiB and was cut; clone the repository for the rest.
        </Flash>
      )}
      {files.map((f) => {
        const isCollapsed = collapsed[f.path] ?? false;
        return (
          <Box
            key={f.path}
            header={
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <button
                  type="button"
                  onClick={() => setCollapsed({ ...collapsed, [f.path]: !isCollapsed })}
                  aria-expanded={!isCollapsed}
                  aria-label={`${isCollapsed ? 'Expand' : 'Collapse'} ${f.path}`}
                  className="rounded p-0.5 text-muted hover:bg-subtle hover:text-fg"
                >
                  {isCollapsed ? <ChevronRightIcon size={16} /> : <ChevronDownIcon size={16} />}
                </button>
                <span className="min-w-0 flex-1 truncate font-mono text-[13px]">
                  {f.status === 'renamed' && f.oldPath ? `${f.oldPath} → ` : ''}
                  {f.path}
                </span>
                <Label tone={STATUS_TONE[f.status]}>{f.status}</Label>
                <span className="font-mono text-xs text-success">+{f.additions}</span>
                <span className="font-mono text-xs text-danger">−{f.deletions}</span>
              </div>
            }
          >
            {!isCollapsed &&
              (f.binary ? (
                <p className="px-4 py-3 text-sm text-muted">Binary file not shown.</p>
              ) : f.hunks.length === 0 ? (
                <p className="px-4 py-3 text-sm text-muted">No content changes (mode or rename only).</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full font-mono text-[12.5px] leading-5">
                    <tbody>
                      {f.hunks.map((h, hi) => (
                        <Fragment key={hi}>
                          <tr className="bg-accent-subtle/60 text-muted">
                            <td colSpan={3} className="px-3 py-1">
                              {h.header}
                            </td>
                          </tr>
                          {h.lines.map((l, li) => (
                            <tr
                              key={li}
                              className={clsx(
                                l.kind === 'add' && 'bg-success-subtle',
                                l.kind === 'del' && 'bg-danger-subtle',
                              )}
                            >
                              <td className="w-12 select-none px-2 text-right text-muted">{l.oldNo ?? ''}</td>
                              <td className="w-12 select-none px-2 text-right text-muted">{l.newNo ?? ''}</td>
                              <td className="whitespace-pre px-3">
                                <span className="select-none text-muted" aria-hidden>
                                  {l.kind === 'add' ? '+' : l.kind === 'del' ? '-' : ' '}
                                </span>
                                {l.kind === 'note' ? <em className="text-muted">{l.text}</em> : l.text || ' '}
                              </td>
                            </tr>
                          ))}
                        </Fragment>
                      ))}
                    </tbody>
                  </table>
                </div>
              ))}
            {footer?.(f)}
          </Box>
        );
      })}
    </div>
  );
}
