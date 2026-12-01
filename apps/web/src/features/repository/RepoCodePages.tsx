import {
  CodeIcon,
  EyeIcon,
  GitBranchIcon,
  GitCommitIcon,
  HistoryIcon,
  LockIcon,
  RepoForkedIcon,
  RepoIcon,
  ShieldCheckIcon,
  ShieldLockIcon,
  StarFillIcon,
  StarIcon,
  TagIcon,
  TrashIcon,
  TriangleDownIcon,
} from '@primer/octicons-react';
import * as RPopover from '@radix-ui/react-popover';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { Button, ButtonLink } from '@/components/ui/Button';
import { Avatar, Box, CodeBlock, Label, RelativeTime } from '@/components/ui/Display';
import { Blankslate, CopyButton, ErrorState, SkeletonRows } from '@/components/ui/Feedback';
import { Field, Input, SearchInput, Select } from '@/components/ui/Form';
import { LoadMore, PageHeader } from '@/components/ui/Navigation';
import { ConfirmDialog, Dialog } from '@/components/ui/Overlay';
import { useAuth } from '@/lib/auth/AuthProvider';
import { shortSha } from '@/lib/format';
import { useCursorList } from '@/lib/useCursorList';
import { useMyWorkspaces } from '@/lib/workspace';
import { AddFileMenu, GoToFile } from './RepoEditPages';
import { FileTable } from './RepoFilePages';
import { useRepo } from './useRepository';

/* -------------------------------- Title bar -------------------------------- */

function ForkDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const { repository, t, r } = useRepo();
  const { api } = useAuth();
  const navigate = useNavigate();
  const workspaces = useMyWorkspaces();
  const [tenantId, setTenantId] = useState(workspaces[0]?.tenant.id ?? '');
  const [name, setName] = useState(repository.name);
  const fork = useMutation({
    mutationFn: async () => {
      const orgs = await api.listOrganizations(tenantId, { limit: 1 });
      const org = orgs.items[0];
      if (!org) throw new Error('The selected workspace has no organization.');
      return api.forkRepository(t, r, { tenantId, organizationId: org.id, name: name.trim() || undefined });
    },
    onSuccess: (repo) => {
      toast.success(`Forked to ${repo.fullName}`);
      navigate(`/${repo.fullName}`);
    },
  });
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Fork ${repository.fullName}`}
      description="A fork is a copy of the repository in another workspace. Its history stays linked to the original."
      footer={
        <>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            variant="primary"
            loading={fork.isPending}
            disabled={!tenantId}
            onClick={() => fork.mutate()}
          >
            Create fork
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Destination workspace" required>
          <Select value={tenantId} onChange={(e) => setTenantId(e.target.value)}>
            {workspaces.map((m) => (
              <option key={m.tenant.id} value={m.tenant.id}>
                {m.tenant.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Repository name">
          <Input value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        {fork.error ? <ErrorState error={fork.error} /> : null}
      </div>
    </Dialog>
  );
}

export function RepoTitleBar() {
  const { repository, t, r } = useRepo();
  const { api } = useAuth();
  const qc = useQueryClient();
  const [forkOpen, setForkOpen] = useState(false);
  const star = useQuery({ queryKey: ['star', r], queryFn: () => api.getStarStatus(t, r) });
  const watch = useQuery({ queryKey: ['watch', r], queryFn: () => api.getWatchStatus(t, r) });
  const stargazers = useQuery({ queryKey: ['stargazers', r], queryFn: () => api.listStargazers(t, r) });
  const watchers = useQuery({ queryKey: ['watchers', r], queryFn: () => api.listWatchers(t, r) });
  const toggleStar = useMutation({
    mutationFn: () => (star.data?.starred ? api.unstarRepo(t, r) : api.starRepo(t, r)),
    onMutate: () => qc.setQueryData(['star', r], { starred: !star.data?.starred }),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['star', r] });
      void qc.invalidateQueries({ queryKey: ['stargazers', r] });
    },
  });
  const toggleWatch = useMutation({
    mutationFn: () => (watch.data?.watching ? api.unwatchRepo(t, r) : api.watchRepo(t, r)),
    onMutate: () => qc.setQueryData(['watch', r], { watching: !watch.data?.watching }),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['watch', r] });
      void qc.invalidateQueries({ queryKey: ['watchers', r] });
    },
  });
  return (
    <div className="flex flex-wrap items-center gap-3 border-b border-default pb-4">
      <Avatar name={repository.owner} size={24} square />
      <h1 className="text-xl font-semibold">{repository.name}</h1>
      <Label icon={repository.visibility === 'PRIVATE' ? LockIcon : undefined}>
        {repository.visibility === 'PRIVATE' ? 'Private' : 'Public'}
      </Label>
      {repository.status === 'ARCHIVED' && <Label tone="warning">Archived</Label>}
      <div className="ml-auto flex flex-wrap gap-2">
        <Button
          size="sm"
          leadingIcon={EyeIcon}
          count={watchers.data?.items.length ?? 0}
          onClick={() => toggleWatch.mutate()}
          aria-pressed={!!watch.data?.watching}
        >
          {watch.data?.watching ? 'Unwatch' : 'Watch'}
        </Button>
        <Button size="sm" leadingIcon={RepoForkedIcon} onClick={() => setForkOpen(true)}>
          Fork
        </Button>
        <Button
          size="sm"
          leadingIcon={star.data?.starred ? StarFillIcon : StarIcon}
          count={stargazers.data?.items.length ?? 0}
          onClick={() => toggleStar.mutate()}
          aria-pressed={!!star.data?.starred}
          className={star.data?.starred ? '[&_svg:first-child]:text-accent' : undefined}
        >
          {star.data?.starred ? 'Starred' : 'Star'}
        </Button>
      </div>
      <ForkDialog open={forkOpen} onOpenChange={setForkOpen} />
    </div>
  );
}

/* --------------------------------- Code tab -------------------------------- */

function CloneMenu() {
  const { repository } = useRepo();
  const [proto, setProto] = useState<'https' | 'ssh'>('https');
  const url = repository.cloneUrls[proto];
  return (
    <RPopover.Root>
      <RPopover.Trigger asChild>
        <Button
          variant="primary"
          leadingIcon={CodeIcon}
          trailingIcon={TriangleDownIcon}
          className="[&_svg]:text-on-emphasis"
        >
          Code
        </Button>
      </RPopover.Trigger>
      <RPopover.Portal>
        <RPopover.Content
          align="end"
          sideOffset={6}
          className="z-50 w-[400px] max-w-[calc(100vw-24px)] rounded-xl border border-default bg-overlay p-4 shadow-overlay"
        >
          <p className="mb-2 flex items-center gap-2 font-semibold">
            <RepoIcon size={16} /> Clone
          </p>
          <div className="mb-2 flex gap-3 border-b border-default text-sm">
            {(['https', 'ssh'] as const).map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setProto(p)}
                className={
                  proto === p ? 'border-b-2 border-accent pb-1.5 font-semibold' : 'pb-1.5 text-muted'
                }
              >
                {p.toUpperCase()}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1 rounded-md border border-default bg-inset pl-2">
            <code className="min-w-0 flex-1 truncate font-mono text-xs">{url}</code>
            <CopyButton value={url} label="Copy clone URL" />
          </div>
          <p className="mt-2 text-xs text-muted">
            {proto === 'https' ? (
              <>
                Use your username and a{' '}
                <Link to="/settings/tokens" className="link">
                  Git token
                </Link>{' '}
                as the password.
              </>
            ) : (
              <>
                Add an{' '}
                <Link to="/settings/ssh-keys" className="link">
                  SSH key
                </Link>{' '}
                to your account first.
              </>
            )}
          </p>
        </RPopover.Content>
      </RPopover.Portal>
    </RPopover.Root>
  );
}

function QuickSetup() {
  const { repository } = useRepo();
  const cmd = `git clone ${repository.cloneUrls.https}
cd ${repository.name}
mkdir -p rules && $EDITOR rules/my-detection.yml
git add rules && git commit -m "Add first detection"
git push origin ${repository.defaultBranch}`;
  return (
    <Box header={<span className="font-semibold">Quick setup</span>}>
      <div className="space-y-3 p-4">
        <p className="text-muted">
          This repository is empty. Push detections in <code className="font-mono">sep.detection/v1</code> or
          Sigma YAML; they are indexed and validated on every push to{' '}
          <code className="font-mono">{repository.defaultBranch}</code>.
        </p>
        <div className="relative">
          <CodeBlock code={cmd} label="Setup commands" />
          <CopyButton value={cmd} className="absolute right-2 top-2" />
        </div>
      </div>
    </Box>
  );
}

export function RepoCodePage() {
  const { repository, t, r } = useRepo();
  const { api } = useAuth();
  const [params, setParams] = useSearchParams();
  const ref = params.get('ref') ?? repository.defaultBranch;
  const branches = useQuery({
    queryKey: ['branches', r],
    queryFn: () => api.listBranches(t, r, { limit: 100 }),
  });
  const tags = useQuery({
    queryKey: ['tags', r, 'count'],
    queryFn: () => api.listTags(t, r, { limit: 100 }),
  });
  const commits = useQuery({
    queryKey: ['commits', r, ref, 'code'],
    queryFn: () => api.listCommits(t, r, { limit: 1, ref }),
    enabled: (branches.data?.items.length ?? 0) > 0,
  });
  const status = useQuery({ queryKey: ['index-status', r], queryFn: () => api.getRuleIndexStatus(t, r) });
  const releases = useQuery({
    queryKey: ['releases', r, 'latest'],
    queryFn: () => api.listReleases(t, r, { limit: 1 }),
  });
  const empty = branches.data && branches.data.items.length === 0;
  const latest = commits.data?.items[0];
  return (
    <div className="container-app py-6">
      <RepoTitleBar />
      <div className="mt-6 grid gap-8 lg:grid-cols-[1fr_300px]">
        <div className="min-w-0 space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <Select
              className="w-auto max-w-[220px] font-medium"
              value={ref}
              onChange={(e) =>
                setParams(e.target.value === repository.defaultBranch ? {} : { ref: e.target.value })
              }
              aria-label="Branch"
            >
              {(branches.data?.items ?? [{ name: repository.defaultBranch }]).map((b) => (
                <option key={b.name} value={b.name}>
                  {b.name}
                </option>
              ))}
            </Select>
            <Link to="branches" className="inline-flex items-center gap-1 text-sm hover:text-brand-fg">
              <GitBranchIcon size={16} className="text-muted" />{' '}
              <strong>{branches.data?.items.length ?? '–'}</strong> Branches
            </Link>
            <Link to="tags" className="inline-flex items-center gap-1 text-sm hover:text-brand-fg">
              <TagIcon size={16} className="text-muted" /> <strong>{tags.data?.items.length ?? '–'}</strong>{' '}
              Tags
            </Link>
            <div className="ml-auto flex flex-wrap gap-2">
              {!empty && <GoToFile refName={ref} />}
              {!empty && <AddFileMenu refName={ref} />}
              <ButtonLink to="rules" leadingIcon={ShieldCheckIcon}>
                Rules
              </ButtonLink>
              <CloneMenu />
            </div>
          </div>
          {branches.isPending ? (
            <SkeletonRows />
          ) : branches.error ? (
            <ErrorState error={branches.error} />
          ) : empty ? (
            <QuickSetup />
          ) : (
            <FileTable
              path=""
              refName={ref}
              header={
                latest ? (
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <Avatar name={latest.author?.username ?? latest.authorName} size={20} />
                    <span className="font-semibold">{latest.author?.username ?? latest.authorName}</span>
                    <Link
                      to={`commit/${latest.sha}`}
                      className="min-w-0 flex-1 truncate text-muted hover:text-brand-fg hover:underline"
                    >
                      {latest.message.split('\n')[0]}
                    </Link>
                    <code className="font-mono text-xs text-muted">{shortSha(latest.sha)}</code>
                    <span className="text-xs text-muted">
                      <RelativeTime iso={latest.authoredAt} />
                    </span>
                    <Link
                      to={`commits?ref=${encodeURIComponent(ref)}`}
                      className="ml-2 inline-flex items-center gap-1 text-xs font-semibold hover:text-brand-fg"
                    >
                      <HistoryIcon size={14} /> Commits
                    </Link>
                  </div>
                ) : (
                  <span className="text-muted">Loading history…</span>
                )
              }
            />
          )}
          {!empty && (
            <p className="text-xs text-muted">
              Add or upload files here, or push with Git; changes to{' '}
              <code className="font-mono">{repository.defaultBranch}</code> are validated and indexed
              automatically ·{' '}
              <Link to="pulls/new" className="link">
                Open a pull request
              </Link>{' '}
              ·{' '}
              <Link to="rules/validate" className="link">
                Validate a rule
              </Link>
            </p>
          )}
        </div>
        <aside className="space-y-6 text-sm">
          <section>
            <h2 className="mb-2 text-base font-semibold">About</h2>
            <p className={repository.description ? '' : 'italic text-muted'}>
              {repository.description || 'No description provided.'}
            </p>
            <ul className="mt-3 space-y-2 text-muted">
              <li className="flex items-center gap-2">
                <ShieldCheckIcon size={16} />{' '}
                {status.data
                  ? `${status.data.report?.rules ?? 0} rules · index ${status.data.status.toLowerCase()}`
                  : 'Rules index…'}
              </li>
              <li className="flex items-center gap-2">
                <GitBranchIcon size={16} /> Default branch{' '}
                <code className="font-mono">{repository.defaultBranch}</code>
              </li>
              <li className="flex items-center gap-2">
                <StarIcon size={16} />{' '}
                <Link to="stargazers" className="hover:text-brand-fg">
                  Stargazers
                </Link>
              </li>
              <li className="flex items-center gap-2">
                <EyeIcon size={16} />{' '}
                <Link to="watchers" className="hover:text-brand-fg">
                  Watchers
                </Link>
              </li>
              {repository.forkedFromId && (
                <li className="flex items-center gap-2">
                  <RepoForkedIcon size={16} /> Fork
                </li>
              )}
            </ul>
          </section>
          <section className="border-t border-default pt-5">
            <h2 className="mb-2 text-base font-semibold">
              <Link to="releases" className="hover:text-brand-fg">
                Releases
              </Link>
            </h2>
            {releases.data?.items[0] ? (
              <Link
                to={`releases/${releases.data.items[0].id}`}
                className="flex items-center gap-2 hover:text-brand-fg"
              >
                <TagIcon size={16} className="text-success" />
                <span className="font-semibold">
                  {releases.data.items[0].name || releases.data.items[0].tag}
                </span>
                <Label tone="success">Latest</Label>
              </Link>
            ) : (
              <p className="text-muted">No releases published</p>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}

/* ------------------------------ Commits/branches ---------------------------- */

export function CommitsPage() {
  const { repository, t, r } = useRepo();
  const { api } = useAuth();
  const [params] = useSearchParams();
  const ref = params.get('ref') ?? repository.defaultBranch;
  const path = params.get('path') ?? '';
  const list = useCursorList(['commits', r, ref, path], (cursor) =>
    api.listCommits(t, r, { limit: 30, ref, cursor, path: path || undefined }),
  );
  return (
    <div className="container-narrow py-6">
      <PageHeader
        title="Commits"
        description={
          <>
            History of{' '}
            {path && (
              <>
                <code className="font-mono">{path}</code> on{' '}
              </>
            )}
            <code className="font-mono">{ref}</code>
          </>
        }
      />
      {list.isPending ? (
        <SkeletonRows rows={8} />
      ) : list.error ? (
        <ErrorState error={list.error} />
      ) : list.items.length === 0 ? (
        <Box>
          <Blankslate icon={GitCommitIcon} title="No commits yet" />
        </Box>
      ) : (
        <Box>
          {list.items.map((c) => (
            <div key={c.sha} className="box-row flex items-start gap-3">
              <Avatar name={c.author?.username ?? c.authorName} size={28} />
              <div className="min-w-0 flex-1">
                <Link
                  to={`/${repository.owner}/${repository.name}/commit/${c.sha}`}
                  className="block truncate font-semibold hover:text-brand-fg hover:underline"
                >
                  {c.message.split('\n')[0]}
                </Link>
                <p className="text-xs text-muted">
                  {c.author?.username ?? c.authorName} committed <RelativeTime iso={c.authoredAt} />
                </p>
              </div>
              <div className="flex items-center gap-1">
                <code className="rounded-md border border-default px-2 py-0.5 font-mono text-xs">
                  {shortSha(c.sha)}
                </code>
                <CopyButton value={c.sha} label="Copy full SHA" />
              </div>
            </div>
          ))}
        </Box>
      )}
      <LoadMore {...list.loadMore} />
    </div>
  );
}

export function BranchesPage() {
  const { repository, t, r, canWrite } = useRepo();
  const { api } = useAuth();
  const qc = useQueryClient();
  const [filter, setFilter] = useState('');
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [from, setFrom] = useState(repository.defaultBranch);
  const [deleting, setDeleting] = useState<string | null>(null);
  const list = useCursorList(['branches', r, 'list'], (cursor) =>
    api.listBranches(t, r, { limit: 100, cursor }),
  );
  const create = useMutation({
    mutationFn: () => api.createBranch(t, r, { name: name.trim(), from }),
    onSuccess: () => {
      toast.success(`Branch ${name} created`);
      setOpen(false);
      setName('');
      void qc.invalidateQueries({ queryKey: ['branches', r] });
    },
  });
  const del = useMutation({
    mutationFn: (b: string) => api.deleteBranch(t, r, b),
    onSuccess: () => {
      setDeleting(null);
      void qc.invalidateQueries({ queryKey: ['branches', r] });
    },
  });
  const items = list.items.filter((b) => b.name.toLowerCase().includes(filter.toLowerCase()));
  return (
    <div className="container-narrow py-6">
      <PageHeader
        title="Branches"
        actions={
          canWrite && (
            <Button variant="primary" leadingIcon={GitBranchIcon} onClick={() => setOpen(true)}>
              New branch
            </Button>
          )
        }
      />
      <SearchInput
        className="mb-4"
        placeholder="Search branches…"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        aria-label="Search branches"
      />
      {list.isPending ? (
        <SkeletonRows />
      ) : list.error ? (
        <ErrorState error={list.error} />
      ) : (
        <Box header={<span className="font-semibold">All branches</span>}>
          {items.map((b) => (
            <div key={b.name} className="box-row flex items-center gap-3">
              <GitBranchIcon size={16} className="text-muted" />
              <Link
                to={`../commits?ref=${encodeURIComponent(b.name)}`}
                relative="path"
                className="rounded-md bg-brand-subtle px-1.5 font-mono text-[13px] text-brand-fg hover:underline"
              >
                {b.name}
              </Link>
              {b.name === repository.defaultBranch && <Label>Default</Label>}
              {b.protected && (
                <Label tone="warning" icon={ShieldLockIcon}>
                  Protected
                </Label>
              )}
              <span className="min-w-0 flex-1 truncate text-sm text-muted">
                {b.commitMessage.split('\n')[0]}
              </span>
              <code className="font-mono text-xs text-muted">{shortSha(b.commitSha)}</code>
              {canWrite && b.name !== repository.defaultBranch && (
                <Button
                  size="sm"
                  variant="invisible"
                  leadingIcon={TrashIcon}
                  aria-label={`Delete ${b.name}`}
                  onClick={() => setDeleting(b.name)}
                />
              )}
            </div>
          ))}
        </Box>
      )}
      <LoadMore {...list.loadMore} />
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="Create a branch"
        footer={
          <>
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              variant="primary"
              disabled={!name.trim()}
              loading={create.isPending}
              onClick={() => create.mutate()}
            >
              Create branch
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Branch name" required>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoFocus
              placeholder="feature/tune-lsass"
              className="font-mono"
            />
          </Field>
          <Field label="Source">
            <Select value={from} onChange={(e) => setFrom(e.target.value)}>
              {list.items.map((b) => (
                <option key={b.name} value={b.name}>
                  {b.name}
                </option>
              ))}
            </Select>
          </Field>
          {create.error ? <ErrorState error={create.error} /> : null}
        </div>
      </Dialog>
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Delete branch ${deleting}?`}
        confirmLabel="Delete"
        danger
        pending={del.isPending}
        error={del.error}
        onConfirm={() => deleting && del.mutate(deleting)}
      />
    </div>
  );
}

export function TagsPage() {
  const { repository, t, r, canWrite } = useRepo();
  const { api } = useAuth();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [target, setTarget] = useState(repository.defaultBranch);
  const [message, setMessage] = useState('');
  const [deleting, setDeleting] = useState<string | null>(null);
  const list = useCursorList(['tags', r], (cursor) => api.listTags(t, r, { limit: 100, cursor }));
  const create = useMutation({
    mutationFn: () =>
      api.createTag(t, r, { name: name.trim(), target, message: message.trim() || undefined }),
    onSuccess: () => {
      setOpen(false);
      setName('');
      void qc.invalidateQueries({ queryKey: ['tags', r] });
    },
  });
  const del = useMutation({
    mutationFn: (n: string) => api.deleteTag(t, r, n),
    onSuccess: () => {
      setDeleting(null);
      void qc.invalidateQueries({ queryKey: ['tags', r] });
    },
  });
  return (
    <div className="container-narrow py-6">
      <PageHeader
        title="Tags"
        actions={
          canWrite && (
            <Button variant="primary" leadingIcon={TagIcon} onClick={() => setOpen(true)}>
              New tag
            </Button>
          )
        }
      />
      {list.isPending ? (
        <SkeletonRows />
      ) : list.error ? (
        <ErrorState error={list.error} />
      ) : list.items.length === 0 ? (
        <Box>
          <Blankslate icon={TagIcon} title="No tags yet">
            Tags mark versions of your rule set, e.g. before a release.
          </Blankslate>
        </Box>
      ) : (
        <Box>
          {list.items.map((tag) => (
            <div key={tag.name} className="box-row flex items-center gap-3">
              <TagIcon size={16} className="text-muted" />
              <span className="font-semibold">{tag.name}</span>
              <span className="min-w-0 flex-1 truncate text-sm text-muted">{tag.message}</span>
              <code className="font-mono text-xs text-muted">{shortSha(tag.commitSha)}</code>
              {canWrite && (
                <Button
                  size="sm"
                  variant="invisible"
                  leadingIcon={TrashIcon}
                  aria-label={`Delete ${tag.name}`}
                  onClick={() => setDeleting(tag.name)}
                />
              )}
            </div>
          ))}
        </Box>
      )}
      <LoadMore {...list.loadMore} />
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="Create a tag"
        footer={
          <>
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              variant="primary"
              disabled={!name.trim()}
              loading={create.isPending}
              onClick={() => create.mutate()}
            >
              Create tag
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Tag name" required>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="v1.0.0" autoFocus />
          </Field>
          <Field label="Target" hint="Branch name or commit SHA">
            <Input value={target} onChange={(e) => setTarget(e.target.value)} className="font-mono" />
          </Field>
          <Field label="Message" hint="Optional (annotated tag)">
            <Input value={message} onChange={(e) => setMessage(e.target.value)} />
          </Field>
          {create.error ? <ErrorState error={create.error} /> : null}
        </div>
      </Dialog>
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Delete tag ${deleting}?`}
        confirmLabel="Delete"
        danger
        pending={del.isPending}
        error={del.error}
        onConfirm={() => deleting && del.mutate(deleting)}
      />
    </div>
  );
}

function PeopleList({ kind }: { kind: 'stargazers' | 'watchers' }) {
  const { t, r, repository } = useRepo();
  const { api } = useAuth();
  const q = useQuery({
    queryKey: [kind, r],
    queryFn: () => (kind === 'stargazers' ? api.listStargazers(t, r) : api.listWatchers(t, r)),
  });
  const I = kind === 'stargazers' ? StarIcon : EyeIcon;
  return (
    <div className="container-narrow py-6">
      <PageHeader
        title={kind === 'stargazers' ? 'Stargazers' : 'Watchers'}
        description={repository.fullName}
      />
      {q.isPending ? (
        <SkeletonRows />
      ) : q.error ? (
        <ErrorState error={q.error} />
      ) : q.data.items.length === 0 ? (
        <Box>
          <Blankslate icon={I} title={kind === 'stargazers' ? 'No stargazers yet' : 'No watchers yet'} />
        </Box>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {q.data.items.map((u) => (
            <div key={u.id} className="box flex items-center gap-3 p-3">
              <Avatar name={u.username} size={32} />
              <span className="font-semibold">{u.username}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export const StargazersPage = () => <PeopleList kind="stargazers" />;
export const WatchersPage = () => <PeopleList kind="watchers" />;
