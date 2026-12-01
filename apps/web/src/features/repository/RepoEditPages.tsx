import { FileIcon, PlusIcon, SearchIcon, TriangleDownIcon, UploadIcon, XIcon } from '@primer/octicons-react';
import * as RPopover from '@radix-ui/react-popover';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { clsx } from 'clsx';
import { Fragment, useEffect, useMemo, useRef, useState, type DragEvent, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { Button } from '@/components/ui/Button';
import { Box } from '@/components/ui/Display';
import { ErrorState, Flash, SkeletonRows } from '@/components/ui/Feedback';
import { Markdown } from '@/components/ui/Markdown';
import { Field, Input, Textarea } from '@/components/ui/Form';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@/components/ui/Overlay';
import { useAuth } from '@/lib/auth/AuthProvider';
import {
  bytesToBase64,
  findFiles,
  joinRepoPath,
  patchBranchName,
  textToBase64,
  type FileMatch,
} from '@/lib/files';
import { formatBytes } from '@/lib/format';
import { refQuery } from './RepoFilePages';
import { useRepo } from './useRepository';

/** Same limit as the API: files in one web commit total at most 10 MiB. */
const COMMIT_LIMIT = 10 * 1024 * 1024;
const encodePath = (path: string) => path.split('/').map(encodeURIComponent).join('/');

/* ------------------------------- Go to file ------------------------------- */

function Highlighted({ match }: { match: FileMatch }) {
  const marks = new Set(match.positions);
  return (
    <>
      {[...match.path].map((ch, i) =>
        marks.has(i) ? (
          <mark key={i} className="bg-transparent font-semibold text-brand-fg">
            {ch}
          </mark>
        ) : (
          <Fragment key={i}>{ch}</Fragment>
        ),
      )}
    </>
  );
}

/** "Go to file" finder (press `t`): fuzzy search over every path of the ref. */
export function GoToFile({ refName, full = false }: { refName: string; full?: boolean }) {
  const { repository, t, r } = useRepo();
  const { api } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const files = useQuery({
    queryKey: ['files', r, refName],
    queryFn: () => api.listFiles(t, r, { ref: refName }),
    enabled: open,
    staleTime: 30_000,
  });
  const matches = useMemo(() => findFiles(files.data?.paths ?? [], query, 50), [files.data, query]);
  const go = (path: string) => {
    setOpen(false);
    setQuery('');
    navigate(
      `/${repository.owner}/${repository.name}/blob/${encodePath(path)}${refQuery(refName, repository.defaultBranch)}`,
    );
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing = target && (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable);
      if (e.key === 't' && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        setOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <RPopover.Root open={open} onOpenChange={setOpen}>
      <RPopover.Trigger asChild>
        <button
          type="button"
          className={clsx(
            'flex h-8 w-full items-center gap-2 rounded-md border border-default bg-surface px-2.5 text-sm text-muted hover:border-muted',
            !full && 'min-w-[180px] sm:w-[240px]',
          )}
        >
          <SearchIcon size={16} />
          <span className="flex-1 text-left">Go to file</span>
          <kbd className="rounded border border-default px-1.5 font-mono text-[11px]">t</kbd>
        </button>
      </RPopover.Trigger>
      <RPopover.Portal>
        <RPopover.Content
          align="start"
          sideOffset={6}
          className="z-50 w-[min(560px,calc(100vw-32px))] rounded-xl border border-default bg-overlay p-2 shadow-overlay"
        >
          <Input
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActive((a) => Math.min(a + 1, matches.length - 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActive((a) => Math.max(a - 1, 0));
              } else if (e.key === 'Enter' && matches[active]) {
                e.preventDefault();
                go(matches[active].path);
              }
            }}
            placeholder="Search files by name or path"
            aria-label="Go to file"
            role="combobox"
            aria-expanded
            aria-controls="go-to-file-results"
          />
          <ul id="go-to-file-results" role="listbox" className="mt-2 max-h-[360px] overflow-y-auto">
            {files.isPending ? (
              <li className="px-2 py-3 text-sm text-muted">Loading files…</li>
            ) : files.error ? (
              <li className="p-2">
                <ErrorState error={files.error} />
              </li>
            ) : matches.length === 0 ? (
              <li className="px-2 py-3 text-sm text-muted">No matching files</li>
            ) : (
              matches.map((m, i) => (
                <li key={m.path} role="option" aria-selected={i === active}>
                  <button
                    type="button"
                    onMouseEnter={() => setActive(i)}
                    onClick={() => go(m.path)}
                    className={clsx(
                      'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left font-mono text-[13px]',
                      i === active ? 'bg-subtle' : '',
                    )}
                  >
                    <FileIcon size={16} className="shrink-0 text-muted" />
                    <span className="min-w-0 truncate">
                      <Highlighted match={m} />
                    </span>
                  </button>
                </li>
              ))
            )}
          </ul>
          {files.data?.truncated && (
            <p className="mt-2 px-2 text-xs text-muted">Only the first 20 000 files are searched.</p>
          )}
        </RPopover.Content>
      </RPopover.Portal>
    </RPopover.Root>
  );
}

/* -------------------------------- Add file -------------------------------- */

/** "Add file" menu: create a file or upload files into `dir` on `refName`. */
export function AddFileMenu({ refName, dir = '' }: { refName: string; dir?: string }) {
  const { repository, canWrite } = useRepo();
  const navigate = useNavigate();
  if (!canWrite) return null;
  const qs = refQuery(refName, repository.defaultBranch);
  const base = `/${repository.owner}/${repository.name}`;
  const suffix = dir ? `/${encodePath(dir)}` : '';
  return (
    <Menu>
      <MenuTrigger asChild>
        <Button trailingIcon={TriangleDownIcon}>Add file</Button>
      </MenuTrigger>
      <MenuContent>
        <MenuItem icon={PlusIcon} onSelect={() => navigate(`${base}/new${suffix}${qs}`)}>
          Create new file
        </MenuItem>
        <MenuItem icon={UploadIcon} onSelect={() => navigate(`${base}/upload${suffix}${qs}`)}>
          Upload files
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}

/** Commit message, optional description and target (this branch or a new one). */
function CommitBox({
  refName,
  defaultMessage,
  busy,
  disabled,
  onCommit,
}: {
  refName: string;
  defaultMessage: string;
  busy: boolean;
  disabled: boolean;
  onCommit: (c: { message: string; newBranch?: string }) => void;
}) {
  const { t, r } = useRepo();
  const { api, me } = useAuth();
  const branches = useQuery({
    queryKey: ['branches', r],
    queryFn: () => api.listBranches(t, r, { limit: 100 }),
  });
  const protectedBranch = branches.data?.items.find((b) => b.name === refName)?.protected ?? false;
  const [summary, setSummary] = useState('');
  const [description, setDescription] = useState('');
  const [mode, setMode] = useState<'direct' | 'branch' | null>(null);
  const [branchName, setBranchName] = useState<string | null>(null);
  const effectiveMode = mode ?? (protectedBranch ? 'branch' : 'direct');
  const suggested = patchBranchName(
    me?.username ?? 'user',
    (branches.data?.items ?? []).map((b) => b.name),
  );
  const newBranch = (branchName ?? suggested).trim();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const title = summary.trim() || defaultMessage;
    const message = description.trim() ? `${title}\n\n${description.trim()}` : title;
    onCommit({ message, ...(effectiveMode === 'branch' ? { newBranch } : {}) });
  };
  return (
    <form onSubmit={submit}>
      <Box header={<span className="font-semibold">Commit changes</span>}>
        <div className="space-y-4 p-4">
          <Field label="Commit message">
            <Input
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              placeholder={defaultMessage}
              maxLength={200}
            />
          </Field>
          <Field label="Extended description" hint="Optional">
            <Textarea
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              maxLength={1800}
            />
          </Field>
          <fieldset className="space-y-2 text-sm">
            <legend className="sr-only">Where to commit</legend>
            <label className={clsx('flex items-start gap-2', protectedBranch && 'text-muted')}>
              <input
                type="radio"
                name="target"
                checked={effectiveMode === 'direct'}
                disabled={protectedBranch}
                onChange={() => setMode('direct')}
                className="mt-1"
              />
              <span>
                Commit directly to the <code className="font-mono">{refName}</code> branch
                {protectedBranch && <span className="block text-xs">This branch is protected.</span>}
              </span>
            </label>
            <label className="flex items-start gap-2">
              <input
                type="radio"
                name="target"
                checked={effectiveMode === 'branch'}
                onChange={() => setMode('branch')}
                className="mt-1"
              />
              <span>Create a new branch for this commit and start a pull request</span>
            </label>
            {effectiveMode === 'branch' && (
              <Input
                value={branchName ?? suggested}
                onChange={(e) => setBranchName(e.target.value)}
                aria-label="New branch name"
                className="ml-6 max-w-[320px] font-mono"
              />
            )}
          </fieldset>
        </div>
        <div className="flex justify-end gap-2 border-t border-default px-4 py-3">
          <Button
            type="submit"
            variant="primary"
            loading={busy}
            disabled={disabled || (effectiveMode === 'branch' && !newBranch)}
          >
            {effectiveMode === 'branch' ? 'Commit and propose changes' : 'Commit changes'}
          </Button>
        </div>
      </Box>
    </form>
  );
}

/** After a commit: new branch → pull request form, otherwise the committed path. */
function useCommitFiles(refName: string, afterPath: (paths: string[]) => string) {
  const { repository, t, r } = useRepo();
  const { api } = useAuth();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const base = `/${repository.owner}/${repository.name}`;
  return useMutation({
    mutationFn: (body: {
      message: string;
      newBranch?: string;
      files: { path: string; content?: string; sha?: string; fromPath?: string; delete?: boolean }[];
    }) => api.commitFiles(t, r, { branch: refName, ...body }),
    onSuccess: (res, body) => {
      for (const key of ['tree', 'files', 'blob', 'commits', 'branches'])
        void qc.invalidateQueries({ queryKey: [key, r] });
      void qc.invalidateQueries({ queryKey: ['commits', r] });
      toast.success(`Committed ${res.paths.length === 1 ? res.paths[0] : `${res.paths.length} files`}`);
      if (body.newBranch) {
        const title = body.message.split('\n')[0] ?? '';
        navigate(
          `${base}/pulls/new?head=${encodeURIComponent(res.branch)}&base=${encodeURIComponent(refName)}&title=${encodeURIComponent(title)}`,
        );
      } else {
        navigate(`${base}/${afterPath(res.paths)}${refQuery(res.branch, repository.defaultBranch)}`);
      }
    },
  });
}

function EditorHeader({
  refName,
  dir,
  children,
}: {
  refName: string;
  dir: string;
  children: React.ReactNode;
}) {
  const { repository } = useRepo();
  const qs = refQuery(refName, repository.defaultBranch);
  const base = `/${repository.owner}/${repository.name}`;
  const parts = dir ? dir.split('/') : [];
  return (
    <div className="mb-4 flex flex-wrap items-center gap-1 text-[15px]">
      <Link to={`${base}${qs}`} className="font-semibold text-brand-fg hover:underline">
        {repository.name}
      </Link>
      {parts.map((p, i) => (
        <Fragment key={i}>
          <span className="text-muted">/</span>
          <Link
            to={`${base}/tree/${encodePath(parts.slice(0, i + 1).join('/'))}${qs}`}
            className="text-brand-fg hover:underline"
          >
            {p}
          </Link>
        </Fragment>
      ))}
      <span className="text-muted">/</span>
      {children}
      <span className="ml-2 text-sm text-muted">
        in <code className="rounded bg-subtle px-1.5 py-0.5 font-mono text-xs text-fg">{refName}</code>
      </span>
    </div>
  );
}

/** `/:owner/:repo/new/<dir>?ref=` — write a new file in the browser. */
export function NewFilePage() {
  const { repository, canWrite } = useRepo();
  const dir = (useParams()['*'] ?? '').replace(/\/+$/, '');
  const [params] = useSearchParams();
  const ref = params.get('ref') ?? repository.defaultBranch;
  const [name, setName] = useState('');
  const [content, setContent] = useState('');
  const path = joinRepoPath(dir, name.trim());
  const commit = useCommitFiles(ref, (paths) => `blob/${encodePath(paths[0] ?? '')}`);
  const tooLarge = new TextEncoder().encode(content).length > COMMIT_LIMIT;
  if (!canWrite) return <NoWriteAccess />;
  return (
    <div className="container-app py-6">
      <EditorHeader refName={ref} dir={dir}>
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Name your file…"
          aria-label="File name"
          autoFocus
          className="h-8 w-[min(360px,100%)] font-mono"
        />
      </EditorHeader>
      {name.trim() && !path && (
        <Flash variant="danger" className="mb-4">
          The path cannot contain “..” or start with “/”.
        </Flash>
      )}
      <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
        <Box
          header={<span className="text-sm text-muted">Edit · use “/” in the name to create folders</span>}
        >
          <CodeEditor value={content} onChange={setContent} />
        </Box>
        <div className="space-y-4">
          {tooLarge && (
            <Flash variant="danger">The file is larger than 10 MiB; push it with Git instead.</Flash>
          )}
          {commit.error ? <ErrorState error={commit.error} /> : null}
          <CommitBox
            refName={ref}
            defaultMessage={`Create ${name.trim().split('/').pop() || 'file'}`}
            busy={commit.isPending}
            disabled={!path || tooLarge}
            onCommit={(c) =>
              path && commit.mutate({ ...c, files: [{ path, content: textToBase64(content) }] })
            }
          />
          <p className="text-xs text-muted">
            Rule files (<code className="font-mono">sep.detection/v1</code> or Sigma) are validated on push
            and indexed when they reach <code className="font-mono">{repository.defaultBranch}</code>.
          </p>
        </div>
      </div>
    </div>
  );
}

interface PickedFile {
  path: string;
  file: File;
}

/** `/:owner/:repo/upload/<dir>?ref=` — upload files (drag & drop or picker), one commit. */
export function UploadFilesPage() {
  const { repository, canWrite } = useRepo();
  const dir = (useParams()['*'] ?? '').replace(/\/+$/, '');
  const [params] = useSearchParams();
  const ref = params.get('ref') ?? repository.defaultBranch;
  const [picked, setPicked] = useState<PickedFile[]>([]);
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const commit = useCommitFiles(ref, () => (dir ? `tree/${encodePath(dir)}` : ''));
  const total = picked.reduce((n, p) => n + p.file.size, 0);
  const add = (files: FileList | File[]) => {
    const next = [...picked];
    for (const file of Array.from(files)) {
      // Folder picks/drops keep their relative path.
      const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
      const path = joinRepoPath(dir, rel);
      if (!path) continue;
      const existing = next.findIndex((p) => p.path === path);
      if (existing >= 0) next[existing] = { path, file };
      else next.push({ path, file });
    }
    setPicked(next.slice(0, 100));
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    add(e.dataTransfer.files);
  };
  const doCommit = async (c: { message: string; newBranch?: string }) => {
    const files = await Promise.all(
      picked.map(async (p) => ({
        path: p.path,
        content: bytesToBase64(new Uint8Array(await p.file.arrayBuffer())),
      })),
    );
    commit.mutate({ ...c, files });
  };
  if (!canWrite) return <NoWriteAccess />;
  return (
    <div className="container-app py-6">
      <EditorHeader refName={ref} dir={dir}>
        <span className="font-semibold">Upload files</span>
      </EditorHeader>
      <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
        <div className="space-y-4">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
            className={clsx(
              'flex flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed px-6 py-14 text-center',
              dragging ? 'border-brand bg-brand-subtle' : 'border-default',
            )}
          >
            <UploadIcon size={32} className="text-muted" />
            <p className="text-base font-semibold">Drag files here to add them to your repository</p>
            <p className="text-sm text-muted">
              or{' '}
              <button type="button" className="link" onClick={() => input.current?.click()}>
                choose your files
              </button>{' '}
              · up to 100 files, 10 MiB in total
            </p>
            <input
              ref={input}
              type="file"
              multiple
              hidden
              onChange={(e) => e.target.files && add(e.target.files)}
              aria-label="Choose files"
            />
          </div>
          {picked.length > 0 && (
            <Box
              header={
                <span className="font-semibold">
                  {picked.length} file(s) · {formatBytes(total)}
                </span>
              }
            >
              {picked.map((p) => (
                <div key={p.path} className="box-row flex items-center gap-3 text-sm">
                  <FileIcon size={16} className="text-muted" />
                  <span className="min-w-0 flex-1 truncate font-mono text-[13px]">{p.path}</span>
                  <span className="text-xs text-muted">{formatBytes(p.file.size)}</span>
                  <button
                    type="button"
                    onClick={() => setPicked(picked.filter((x) => x.path !== p.path))}
                    aria-label={`Remove ${p.path}`}
                    className="rounded p-1 text-muted hover:bg-subtle hover:text-danger"
                  >
                    <XIcon size={16} />
                  </button>
                </div>
              ))}
            </Box>
          )}
        </div>
        <div className="space-y-4">
          {total > COMMIT_LIMIT && (
            <Flash variant="danger">Files total more than 10 MiB; push large changes with Git.</Flash>
          )}
          {commit.error ? <ErrorState error={commit.error} /> : null}
          <Flash variant="info">Files that already exist at the same path are replaced.</Flash>
          <CommitBox
            refName={ref}
            defaultMessage="Add files via upload"
            busy={commit.isPending}
            disabled={picked.length === 0 || total > COMMIT_LIMIT}
            onCommit={(c) => void doCommit(c)}
          />
        </div>
      </div>
    </div>
  );
}

/** Monospace editor; Tab inserts two spaces (YAML) instead of leaving the field. */
function CodeEditor({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <textarea
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Tab' && !e.shiftKey) {
          e.preventDefault();
          const el = e.currentTarget;
          const { selectionStart: start, selectionEnd: end } = el;
          onChange(`${value.slice(0, start)}  ${value.slice(end)}`);
          requestAnimationFrame(() => el.setSelectionRange(start + 2, start + 2));
        }
      }}
      spellCheck={false}
      aria-label="File contents"
      placeholder={'schema: sep.detection/v1\nid: …'}
      className="block min-h-[420px] w-full resize-y bg-transparent p-4 font-mono text-[13px] leading-5 outline-none"
    />
  );
}

function useBlob(path: string, ref: string) {
  const { t, r } = useRepo();
  const { api } = useAuth();
  return useQuery({
    queryKey: ['blob', r, ref, path],
    queryFn: () => api.getBlob(t, r, { ref, path }),
    // The edit is based on this exact version (its sha guards against lost updates).
    staleTime: Infinity,
    gcTime: 0,
  });
}

/** `/:owner/:repo/edit/<path>?ref=` — edit (and optionally rename) a text file. */
export function EditFilePage() {
  const { repository, canWrite } = useRepo();
  const path = useParams()['*'] ?? '';
  const [params] = useSearchParams();
  const ref = params.get('ref') ?? repository.defaultBranch;
  const blob = useBlob(path, ref);
  if (!canWrite) return <NoWriteAccess />;
  if (blob.isPending)
    return (
      <div className="container-app py-6">
        <SkeletonRows rows={8} />
      </div>
    );
  if (blob.error)
    return (
      <div className="container-app py-6">
        <ErrorState error={blob.error} />
      </div>
    );
  if (blob.data.content === null)
    return (
      <div className="container-narrow py-10">
        <Flash variant="warning">
          {blob.data.binary ? 'Binary files' : 'Files larger than 1 MiB'} cannot be edited in the browser;
          change them with Git.
        </Flash>
      </div>
    );
  return (
    <FileEditor
      key={blob.data.sha}
      refName={ref}
      path={path}
      sha={blob.data.sha}
      original={blob.data.content}
    />
  );
}

function FileEditor({
  refName,
  path,
  sha,
  original,
}: {
  refName: string;
  path: string;
  sha: string;
  original: string;
}) {
  const { repository } = useRepo();
  const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
  const [name, setName] = useState(path.slice(dir ? dir.length + 1 : 0));
  const [content, setContent] = useState(original);
  const [view, setView] = useState<'edit' | 'preview'>('edit');
  const newPath = joinRepoPath(dir, name.trim());
  const renamed = newPath !== null && newPath !== path;
  const dirty = renamed || content !== original;
  const commit = useCommitFiles(refName, (paths) => `blob/${encodePath(paths[0] ?? '')}`);
  const markdown = /\.(md|markdown)$/i.test(newPath ?? path);
  const fileName = (newPath ?? path).split('/').pop() ?? path;
  const base = `/${repository.owner}/${repository.name}`;
  return (
    <div className="container-app py-6">
      <EditorHeader refName={refName} dir={dir}>
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          aria-label="File name"
          className="h-8 w-[min(360px,100%)] font-mono"
        />
        <Link
          to={`${base}/blob/${encodePath(path)}${refQuery(refName, repository.defaultBranch)}`}
          className="ml-2 text-sm text-muted hover:text-fg"
        >
          Cancel changes
        </Link>
      </EditorHeader>
      {name.trim() && !newPath && (
        <Flash variant="danger" className="mb-4">
          The path cannot contain “..” or start with “/”.
        </Flash>
      )}
      <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
        <Box
          header={
            <div className="flex flex-1 items-center gap-3">
              {markdown ? (
                <span className="inline-flex overflow-hidden rounded-md border border-default text-xs">
                  {(['edit', 'preview'] as const).map((v) => (
                    <button
                      key={v}
                      type="button"
                      onClick={() => setView(v)}
                      aria-pressed={view === v}
                      className={clsx(
                        'px-3 py-1 font-semibold capitalize',
                        view === v ? 'bg-surface text-fg' : 'text-muted hover:bg-subtle',
                      )}
                    >
                      {v}
                    </button>
                  ))}
                </span>
              ) : (
                <span className="text-sm text-muted">Edit</span>
              )}
              {dirty && <span className="ml-auto text-xs text-accent">Unsaved changes</span>}
            </div>
          }
        >
          {markdown && view === 'preview' ? (
            <div className="p-6">
              <Markdown source={content} />
            </div>
          ) : (
            <CodeEditor value={content} onChange={setContent} />
          )}
        </Box>
        <div className="space-y-4">
          {commit.error ? <ErrorState error={commit.error} /> : null}
          <CommitBox
            refName={refName}
            defaultMessage={
              renamed && content === original ? `Rename ${path} to ${newPath}` : `Update ${fileName}`
            }
            busy={commit.isPending}
            disabled={!dirty || !newPath}
            onCommit={(c) =>
              newPath &&
              commit.mutate({
                ...c,
                files: [
                  {
                    path: newPath,
                    content: textToBase64(content),
                    sha,
                    ...(renamed ? { fromPath: path } : {}),
                  },
                ],
              })
            }
          />
          <p className="text-xs text-muted">
            If someone changes this file before you commit, the commit is refused so no work is overwritten.
          </p>
        </div>
      </div>
    </div>
  );
}

/** `/:owner/:repo/delete/<path>?ref=` — delete a file in its own commit. */
export function DeleteFilePage() {
  const { repository, canWrite } = useRepo();
  const path = useParams()['*'] ?? '';
  const [params] = useSearchParams();
  const ref = params.get('ref') ?? repository.defaultBranch;
  const blob = useBlob(path, ref);
  const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
  const commit = useCommitFiles(ref, () => (dir ? `tree/${encodePath(dir)}` : ''));
  if (!canWrite) return <NoWriteAccess />;
  const fileName = path.split('/').pop() ?? path;
  return (
    <div className="container-app py-6">
      <EditorHeader refName={ref} dir={dir}>
        <span className="font-semibold">{fileName}</span>
      </EditorHeader>
      <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
        <div className="space-y-4">
          <Flash variant="danger" title="Delete this file">
            The file is removed in a new commit; it stays in the repository history and can be restored with
            Git.
          </Flash>
          {blob.error ? <ErrorState error={blob.error} /> : null}
          {blob.data?.content != null && (
            <Box header={<span className="font-mono text-sm">{path}</span>}>
              <pre className="max-h-[420px] overflow-auto p-4 font-mono text-[12.5px] leading-5 text-muted line-through decoration-danger/50">
                {blob.data.content}
              </pre>
            </Box>
          )}
        </div>
        <div className="space-y-4">
          {commit.error ? <ErrorState error={commit.error} /> : null}
          <CommitBox
            refName={ref}
            defaultMessage={`Delete ${fileName}`}
            busy={commit.isPending}
            disabled={!blob.data}
            onCommit={(c) =>
              blob.data && commit.mutate({ ...c, files: [{ path, delete: true, sha: blob.data.sha }] })
            }
          />
        </div>
      </div>
    </div>
  );
}

function NoWriteAccess() {
  return (
    <div className="container-narrow py-10">
      <Flash variant="warning">You need write access to this repository to add files.</Flash>
    </div>
  );
}
