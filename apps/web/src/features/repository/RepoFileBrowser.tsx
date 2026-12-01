/**
 * GitHub-style file browser chrome for the tree and blob pages: a collapsible
 * file-tree sidebar (branch picker, add file, go to file, lazy directory tree),
 * the path header with copy/more actions and the latest-commit bar.
 */
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  FileDirectoryFillIcon,
  FileDirectoryOpenFillIcon,
  FileIcon,
  FileSubmoduleIcon,
  GitBranchIcon,
  HistoryIcon,
  KebabHorizontalIcon,
  LinkIcon,
  PlusIcon,
  SidebarCollapseIcon,
  SidebarExpandIcon,
  TriangleDownIcon,
} from '@primer/octicons-react';
import { useQuery } from '@tanstack/react-query';
import { clsx } from 'clsx';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { Avatar, RelativeTime } from '@/components/ui/Display';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '@/components/ui/Overlay';
import type { TreeEntryDto } from '@/lib/api/types';
import { useAuth } from '@/lib/auth/AuthProvider';
import { shortSha } from '@/lib/format';
import { AddFileMenu, GoToFile } from './RepoEditPages';
import { refQuery } from './RepoFilePages';
import { useRepo } from './useRepository';

const encodePath = (path: string) => path.split('/').map(encodeURIComponent).join('/');
const STORAGE_KEY = 'sep.fileTree.open';

function readOpen(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) !== 'false';
  } catch {
    return true;
  }
}

function writeOpen(open: boolean) {
  try {
    localStorage.setItem(STORAGE_KEY, String(open));
  } catch {
    /* storage unavailable: keep the in-memory state */
  }
}

function useIsDesktop(): boolean {
  const query = '(min-width: 1024px)';
  const [match, setMatch] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mql = window.matchMedia(query);
    const on = () => setMatch(mql.matches);
    mql.addEventListener('change', on);
    return () => mql.removeEventListener('change', on);
  }, []);
  return match;
}

/** Every ancestor directory of a path ("a/b/c" -> ["a", "a/b"]). */
export function ancestorDirs(path: string): string[] {
  const parts = path.split('/').filter(Boolean);
  return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('/'));
}

async function copy(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(`${what} copied`);
  } catch {
    toast.error('Copy failed');
  }
}

/* ---------------------------------- Tree ---------------------------------- */

function useTreeLevel(refName: string, path: string, enabled = true) {
  const { t, r } = useRepo();
  const { api } = useAuth();
  // Same key as FileTable: a directory is fetched once for both.
  return useQuery({
    queryKey: ['tree', r, refName, path],
    queryFn: () => api.getTree(t, r, { ref: refName, path: path || undefined }),
    enabled,
    staleTime: 30_000,
  });
}

function TreeLevel({
  refName,
  dir,
  depth,
  current,
  expanded,
  toggle,
}: {
  refName: string;
  dir: string;
  depth: number;
  current: string;
  expanded: Set<string>;
  toggle: (path: string) => void;
}) {
  const level = useTreeLevel(refName, dir);
  if (level.isPending) {
    return (
      <li className="py-1 text-xs text-muted" style={{ paddingLeft: 12 + depth * 16 }}>
        Loading…
      </li>
    );
  }
  if (level.error) {
    return (
      <li className="py-1 text-xs text-danger" style={{ paddingLeft: 12 + depth * 16 }}>
        Could not load this folder
      </li>
    );
  }
  return (
    <>
      {level.data.entries.map((e) => (
        <TreeItem
          key={e.path}
          entry={e}
          refName={refName}
          depth={depth}
          current={current}
          expanded={expanded}
          toggle={toggle}
        />
      ))}
    </>
  );
}

function TreeItem({
  entry,
  refName,
  depth,
  current,
  expanded,
  toggle,
}: {
  entry: TreeEntryDto;
  refName: string;
  depth: number;
  current: string;
  expanded: Set<string>;
  toggle: (path: string) => void;
}) {
  const { repository } = useRepo();
  const base = `/${repository.owner}/${repository.name}`;
  const qs = refQuery(refName, repository.defaultBranch);
  const dir = entry.type === 'dir';
  const open = dir && expanded.has(entry.path);
  const active = entry.path === current;
  const Icon = dir
    ? open
      ? FileDirectoryOpenFillIcon
      : FileDirectoryFillIcon
    : entry.type === 'submodule'
      ? FileSubmoduleIcon
      : FileIcon;
  return (
    <li role="treeitem" aria-expanded={dir ? open : undefined} aria-selected={active}>
      <div
        className={clsx(
          'group relative flex items-center gap-1 rounded-md pr-2 text-sm',
          active ? 'bg-subtle font-semibold' : 'hover:bg-subtle',
        )}
        style={{ paddingLeft: 4 + depth * 16 }}
      >
        {active && <span aria-hidden className="absolute -left-2 top-1 bottom-1 w-1 rounded-full bg-brand" />}
        {dir ? (
          <button
            type="button"
            onClick={() => toggle(entry.path)}
            aria-label={open ? `Collapse ${entry.name}` : `Expand ${entry.name}`}
            className="flex h-7 w-5 shrink-0 items-center justify-center text-muted hover:text-fg"
          >
            {open ? <ChevronDownIcon size={14} /> : <ChevronRightIcon size={14} />}
          </button>
        ) : (
          <span className="w-5 shrink-0" />
        )}
        <Icon size={16} className={clsx('shrink-0', dir ? 'text-brand-fg' : 'text-muted')} />
        {entry.type === 'submodule' ? (
          <span className="truncate py-1.5 pl-1">{entry.name}</span>
        ) : (
          <Link
            to={`${base}/${dir ? 'tree' : 'blob'}/${encodePath(entry.path)}${qs}`}
            onClick={() => dir && !open && toggle(entry.path)}
            className="min-w-0 flex-1 truncate py-1.5 pl-1"
            title={entry.path}
            aria-current={active ? 'page' : undefined}
          >
            {entry.name}
          </Link>
        )}
      </div>
      {open && (
        <ul role="group">
          <TreeLevel
            refName={refName}
            dir={entry.path}
            depth={depth + 1}
            current={current}
            expanded={expanded}
            toggle={toggle}
          />
        </ul>
      )}
    </li>
  );
}

function BranchPicker({ refName, path, kind }: { refName: string; path: string; kind: 'tree' | 'blob' }) {
  const { repository, t, r } = useRepo();
  const { api } = useAuth();
  const navigate = useNavigate();
  const branches = useQuery({
    queryKey: ['branches', r],
    queryFn: () => api.listBranches(t, r, { limit: 100 }),
  });
  const base = `/${repository.owner}/${repository.name}`;
  return (
    <Menu>
      <MenuTrigger asChild>
        <button
          type="button"
          className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md border border-default bg-subtle px-2.5 text-sm font-semibold hover:border-muted"
          aria-label={`Switch branch, current ${refName}`}
        >
          <GitBranchIcon size={16} className="shrink-0 text-muted" />
          <span className="min-w-0 flex-1 truncate text-left">{refName}</span>
          <TriangleDownIcon size={16} className="shrink-0 text-muted" />
        </button>
      </MenuTrigger>
      <MenuContent align="start" className="max-h-80 w-64 overflow-y-auto">
        {(branches.data?.items ?? [{ name: repository.defaultBranch }]).map((b) => (
          <MenuItem
            key={b.name}
            icon={GitBranchIcon}
            onSelect={() => {
              const qs = refQuery(b.name, repository.defaultBranch);
              // The path may not exist on the other branch: open it there; the page shows a 404 state.
              navigate(path ? `${base}/${kind}/${encodePath(path)}${qs}` : `${base}${qs}`);
            }}
          >
            <span className={clsx(b.name === refName && 'font-semibold')}>{b.name}</span>
            {b.name === repository.defaultBranch && <span className="ml-2 text-xs text-muted">default</span>}
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  );
}

function FileTreeSidebar({
  refName,
  path,
  kind,
  onClose,
}: {
  refName: string;
  path: string;
  kind: 'tree' | 'blob';
  onClose: () => void;
}) {
  const { repository, canWrite } = useRepo();
  // Folders on the way to the current file/folder open automatically; explicit
  // clicks override that (derived state, no effect needed).
  const [toggled, setToggled] = useState<Map<string, boolean>>(() => new Map());
  const expanded = useMemo(() => {
    const set = new Set([...ancestorDirs(path), ...(kind === 'tree' && path ? [path] : [])]);
    for (const [p, isOpen] of toggled) {
      if (isOpen) set.add(p);
      else set.delete(p);
    }
    return set;
  }, [path, kind, toggled]);
  const toggle = (p: string) => setToggled((prev) => new Map(prev).set(p, !expanded.has(p)));
  const dir = kind === 'tree' ? path : path.split('/').slice(0, -1).join('/');
  const base = `/${repository.owner}/${repository.name}`;
  const qs = refQuery(refName, repository.defaultBranch);
  return (
    <aside
      aria-label="File tree"
      className="flex min-h-0 flex-col gap-3 lg:sticky lg:top-4 lg:max-h-[calc(100dvh-2rem)]"
    >
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onClose}
          aria-label="Collapse file tree"
          title="Collapse file tree"
          className="inline-flex h-8 w-8 items-center justify-center rounded-md text-muted hover:bg-subtle hover:text-fg"
        >
          <SidebarExpandIcon size={16} />
        </button>
        <h2 className="text-base font-semibold">Files</h2>
      </div>
      <div className="flex gap-2">
        <BranchPicker refName={refName} path={path} kind={kind} />
        {canWrite && (
          <Link
            to={`${base}/new${dir ? `/${encodePath(dir)}` : ''}${qs}`}
            aria-label="Add file"
            title="Add file"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-default text-muted hover:border-muted hover:text-fg"
          >
            <PlusIcon size={16} />
          </Link>
        )}
      </div>
      <GoToFile refName={refName} full />
      <ul
        role="tree"
        aria-label={`${repository.name} files`}
        className="min-h-0 flex-1 overflow-y-auto pb-4 pl-2"
      >
        <TreeLevel refName={refName} dir="" depth={0} current={path} expanded={expanded} toggle={toggle} />
      </ul>
    </aside>
  );
}

/* --------------------------------- Header --------------------------------- */

function MoreMenu({ path, refName, sha }: { path: string; refName: string; sha?: string }) {
  const { repository } = useRepo();
  const navigate = useNavigate();
  const base = `/${repository.owner}/${repository.name}`;
  const qs = new URLSearchParams({
    ...(refName !== repository.defaultBranch ? { ref: refName } : {}),
    ...(path ? { path } : {}),
  }).toString();
  return (
    <Menu>
      <MenuTrigger asChild>
        <button
          type="button"
          aria-label="More file actions"
          className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-default text-muted hover:border-muted hover:text-fg"
        >
          <KebabHorizontalIcon size={16} />
        </button>
      </MenuTrigger>
      <MenuContent>
        <MenuItem icon={CopyIcon} onSelect={() => void copy(path || '/', 'Path')}>
          Copy path
        </MenuItem>
        {sha && (
          <MenuItem
            icon={LinkIcon}
            onSelect={() =>
              void copy(`${window.location.origin}${base}/blob/${encodePath(path)}?ref=${sha}`, 'Permalink')
            }
          >
            Copy permalink
          </MenuItem>
        )}
        <MenuSeparator />
        <MenuItem icon={HistoryIcon} onSelect={() => navigate(`${base}/commits${qs ? `?${qs}` : ''}`)}>
          View history
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}

/** Author, message, short sha, time and History link of the newest commit touching `path`. */
export function LatestCommitBar({ path, refName }: { path: string; refName: string }) {
  const { repository, t, r } = useRepo();
  const { api } = useAuth();
  const commits = useQuery({
    queryKey: ['commits', r, refName, 'latest', path],
    queryFn: () => api.listCommits(t, r, { limit: 1, ref: refName, path: path || undefined }),
  });
  const base = `/${repository.owner}/${repository.name}`;
  const c = commits.data?.items[0];
  const historyQs = new URLSearchParams({
    ...(refName !== repository.defaultBranch ? { ref: refName } : {}),
    ...(path ? { path } : {}),
  }).toString();
  const name = c ? (c.author?.username ?? c.authorName) : '';
  return (
    <div className="flex min-h-[52px] items-center gap-3 rounded-md border border-default bg-subtle px-4 py-2.5 text-sm">
      {commits.isPending ? (
        <span className="h-4 w-1/2 animate-pulse rounded bg-[var(--border-default)]" />
      ) : !c ? (
        <span className="text-muted">No commits yet</span>
      ) : (
        <>
          <Avatar name={name} size={24} />
          {c.author ? (
            <Link to={`/users/${c.author.username}`} className="shrink-0 font-semibold hover:underline">
              {c.author.username}
            </Link>
          ) : (
            <span className="shrink-0 font-semibold">{c.authorName}</span>
          )}
          <Link
            to={`${base}/commit/${c.sha}`}
            className="min-w-0 flex-1 truncate text-muted hover:text-brand-fg hover:underline"
            title={c.message}
          >
            {c.message.split('\n')[0]}
          </Link>
          <Link
            to={`${base}/commit/${c.sha}`}
            className="hidden shrink-0 font-mono text-xs text-muted hover:text-brand-fg sm:inline"
          >
            {shortSha(c.sha)}
          </Link>
          <span className="hidden shrink-0 text-xs text-muted sm:inline">
            · <RelativeTime iso={c.authoredAt} />
          </span>
          <Link
            to={`${base}/commits${historyQs ? `?${historyQs}` : ''}`}
            className="inline-flex shrink-0 items-center gap-1 font-semibold hover:text-brand-fg"
          >
            <HistoryIcon size={16} /> <span className="hidden sm:inline">History</span>
          </Link>
        </>
      )}
    </div>
  );
}

/* --------------------------------- Layout --------------------------------- */

export function FileBrowserLayout({
  kind,
  path,
  refName,
  breadcrumbs,
  sha,
  children,
}: {
  kind: 'tree' | 'blob';
  path: string;
  refName: string;
  breadcrumbs: ReactNode;
  /** Commit of the shown file, for "Copy permalink". */
  sha?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(readOpen);
  const desktop = useIsDesktop();
  const setTree = (next: boolean) => {
    setOpen(next);
    writeOpen(next);
  };
  // The tree (and its "Go to file") is only mounted where it is visible.
  const showTree = open && desktop;
  return (
    <div
      className={clsx(
        'mx-auto grid max-w-[1600px] gap-6 px-4 py-6 md:px-6',
        showTree && 'grid-cols-[296px_minmax(0,1fr)]',
      )}
    >
      {showTree && (
        <div className="border-r border-default pr-4">
          <FileTreeSidebar refName={refName} path={path} kind={kind} onClose={() => setTree(false)} />
        </div>
      )}
      <div className="min-w-0 space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          {desktop && !open && (
            <button
              type="button"
              onClick={() => setTree(true)}
              aria-label="Expand file tree"
              title="Expand file tree"
              className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-default text-muted hover:text-fg"
            >
              <SidebarCollapseIcon size={16} />
            </button>
          )}
          {!showTree && (
            <span className="inline-flex items-center gap-1 rounded-md border border-default px-2 py-1 text-xs font-medium text-muted">
              <GitBranchIcon size={14} /> {refName}
            </span>
          )}
          {breadcrumbs}
          {path && (
            <button
              type="button"
              onClick={() => void copy(path, 'Path')}
              aria-label="Copy path"
              title="Copy path"
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-subtle hover:text-fg"
            >
              <CopyIcon size={16} />
            </button>
          )}
          <div className="ml-auto flex items-center gap-2">
            {!showTree && <GoToFile refName={refName} />}
            {kind === 'tree' && <AddFileMenu refName={refName} dir={path} />}
            <MoreMenu path={path} refName={refName} sha={kind === 'blob' ? sha : undefined} />
          </div>
        </div>
        <LatestCommitBar path={path} refName={refName} />
        {children}
      </div>
    </div>
  );
}
