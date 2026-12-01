import {
  ArchiveIcon,
  BookIcon,
  GearIcon,
  PencilIcon,
  PlusIcon,
  RepoPushIcon,
  ShieldLockIcon,
  TagIcon,
  TrashIcon,
} from '@primer/octicons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, Navigate, Outlet, useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { Button, ButtonLink } from '@/components/ui/Button';
import { Avatar, Box, Label, RelativeTime } from '@/components/ui/Display';
import { Blankslate, ErrorState, Flash, PageSpinner, SkeletonRows } from '@/components/ui/Feedback';
import { Checkbox, Field, Input, Select, Textarea } from '@/components/ui/Form';
import { Markdown } from '@/components/ui/Markdown';
import { MarkdownEditor } from '@/components/ui/MarkdownEditor';
import { Breadcrumbs, LoadMore, PageHeader, SideNav } from '@/components/ui/Navigation';
import { ConfirmDialog, Dialog } from '@/components/ui/Overlay';
import type { BranchProtectionDto } from '@/lib/api/types';
import { useAuth } from '@/lib/auth/AuthProvider';
import { useCursorList } from '@/lib/useCursorList';
import { useMyWorkspaces } from '@/lib/workspace';
import { useRepo } from './useRepository';

/* --------------------------------- Releases -------------------------------- */

function ReleaseDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const { repository, t, r } = useRepo();
  const { api } = useAuth();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [tag, setTag] = useState('');
  const [target, setTarget] = useState(repository.defaultBranch);
  const [name, setName] = useState('');
  const [body, setBody] = useState('');
  const [draft, setDraft] = useState(false);
  const [prerelease, setPrerelease] = useState(false);
  const create = useMutation({
    mutationFn: () =>
      api.createRelease(t, r, {
        tag: tag.trim(),
        target,
        name: name.trim() || undefined,
        body: body.trim() || undefined,
        draft,
        prerelease,
      }),
    onSuccess: (rel) => {
      void qc.invalidateQueries({ queryKey: ['releases', r] });
      onOpenChange(false);
      navigate(String(rel.id));
    },
  });
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title="Draft a new release"
      description="Releases mark a reviewed version of your rule set. A new tag is created when it does not exist."
      footer={
        <>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            variant="primary"
            disabled={!tag.trim()}
            loading={create.isPending}
            onClick={() => create.mutate()}
          >
            {draft ? 'Save draft' : 'Publish release'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Tag" required>
            <Input value={tag} onChange={(e) => setTag(e.target.value)} placeholder="v1.2.0" autoFocus />
          </Field>
          <Field label="Target" hint="Branch or commit for a new tag">
            <Input value={target} onChange={(e) => setTarget(e.target.value)} className="font-mono" />
          </Field>
        </div>
        <Field label="Release title">
          <Input value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <MarkdownEditor
          value={body}
          onChange={setBody}
          label="Release notes"
          placeholder="What changed in this rule set?"
        />
        <div className="flex gap-6">
          <Checkbox label="Draft" checked={draft} onChange={(e) => setDraft(e.target.checked)} />
          <Checkbox
            label="Pre-release"
            checked={prerelease}
            onChange={(e) => setPrerelease(e.target.checked)}
          />
        </div>
        {create.error ? <ErrorState error={create.error} /> : null}
      </div>
    </Dialog>
  );
}

export function ReleasesPage() {
  const { t, r, canWrite } = useRepo();
  const { api } = useAuth();
  const [open, setOpen] = useState(false);
  const list = useCursorList(['releases', r], (cursor) => api.listReleases(t, r, { limit: 20, cursor }));
  return (
    <div className="container-narrow py-6">
      <PageHeader
        title="Releases"
        actions={
          <>
            <ButtonLink to="../tags" relative="path" leadingIcon={TagIcon}>
              Tags
            </ButtonLink>
            {canWrite && (
              <Button variant="primary" onClick={() => setOpen(true)}>
                Draft a new release
              </Button>
            )}
          </>
        }
      />
      {list.isPending ? (
        <SkeletonRows />
      ) : list.error ? (
        <ErrorState error={list.error} />
      ) : list.items.length === 0 ? (
        <Box>
          <Blankslate icon={TagIcon} title="There aren’t any releases here">
            Create a release to share a reviewed version of your detections.
          </Blankslate>
        </Box>
      ) : (
        <div className="space-y-4">
          {list.items.map((rel, i) => (
            <article key={rel.id} className="box p-5">
              <div className="flex flex-wrap items-center gap-2">
                <Link to={String(rel.id)} className="text-xl font-semibold hover:text-brand-fg">
                  {rel.name || rel.tag}
                </Link>
                {i === 0 && !rel.draft && !rel.prerelease && <Label tone="success">Latest</Label>}
                {rel.draft && <Label>Draft</Label>}
                {rel.prerelease && <Label tone="warning">Pre-release</Label>}
              </div>
              <p className="mt-1 text-xs text-muted">
                <TagIcon size={12} /> {rel.tag} · {rel.author.username} released{' '}
                <RelativeTime iso={rel.publishedAt ?? rel.createdAt} />
              </p>
              <div className="mt-3">
                <Markdown source={rel.body} />
              </div>
            </article>
          ))}
        </div>
      )}
      <LoadMore {...list.loadMore} />
      {open && <ReleaseDialog open={open} onOpenChange={setOpen} />}
    </div>
  );
}

export function ReleaseDetailPage() {
  const { repository, t, r, canWrite } = useRepo();
  const { releaseId = '0' } = useParams();
  const id = Number(releaseId);
  const { api } = useAuth();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [edit, setEdit] = useState<{
    name: string;
    body: string;
    draft: boolean;
    prerelease: boolean;
  } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const rel = useQuery({ queryKey: ['release', r, id], queryFn: () => api.getRelease(t, r, id) });
  const save = useMutation({
    mutationFn: () => api.updateRelease(t, r, id, edit!),
    onSuccess: () => {
      setEdit(null);
      void qc.invalidateQueries({ queryKey: ['release', r, id] });
      void qc.invalidateQueries({ queryKey: ['releases', r] });
    },
  });
  const del = useMutation({
    mutationFn: () => api.deleteRelease(t, r, id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['releases', r] });
      navigate('..', { relative: 'path' });
    },
  });
  if (rel.isPending) return <PageSpinner />;
  if (rel.error)
    return (
      <div className="container-narrow py-6">
        <ErrorState error={rel.error} />
      </div>
    );
  const d = rel.data;
  return (
    <div className="container-narrow py-6">
      <Breadcrumbs
        items={[{ label: 'Releases', to: `/${repository.fullName}/releases` }, { label: d.name || d.tag }]}
      />
      <article className="box mt-4 p-6">
        {edit ? (
          <div className="space-y-4">
            <Field label="Release title">
              <Input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
            </Field>
            <MarkdownEditor
              value={edit.body}
              onChange={(v) => setEdit({ ...edit, body: v })}
              label="Release notes"
            />
            <div className="flex gap-6">
              <Checkbox
                label="Draft"
                checked={edit.draft}
                onChange={(e) => setEdit({ ...edit, draft: e.target.checked })}
              />
              <Checkbox
                label="Pre-release"
                checked={edit.prerelease}
                onChange={(e) => setEdit({ ...edit, prerelease: e.target.checked })}
              />
            </div>
            {save.error ? <ErrorState error={save.error} /> : null}
            <div className="flex justify-end gap-2">
              <Button onClick={() => setEdit(null)}>Cancel</Button>
              <Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>
                Update release
              </Button>
            </div>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-semibold">{d.name || d.tag}</h1>
              {d.draft && <Label>Draft</Label>}
              {d.prerelease && <Label tone="warning">Pre-release</Label>}
              {canWrite && (
                <div className="ml-auto flex gap-2">
                  <Button
                    size="sm"
                    leadingIcon={PencilIcon}
                    onClick={() =>
                      setEdit({ name: d.name, body: d.body, draft: d.draft, prerelease: d.prerelease })
                    }
                  >
                    Edit
                  </Button>
                  <Button
                    size="sm"
                    variant="danger"
                    leadingIcon={TrashIcon}
                    onClick={() => setDeleting(true)}
                  >
                    Delete
                  </Button>
                </div>
              )}
            </div>
            <p className="mt-1 flex items-center gap-2 text-sm text-muted">
              <Avatar name={d.author.username} size={20} /> {d.author.username} · tag{' '}
              <code className="font-mono">{d.tag}</code> · <RelativeTime iso={d.publishedAt ?? d.createdAt} />
            </p>
            <div className="mt-5">
              <Markdown source={d.body} />
            </div>
          </>
        )}
      </article>
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={`Delete release ${d.name || d.tag}?`}
        confirmLabel="Delete release"
        danger
        pending={del.isPending}
        error={del.error}
        onConfirm={() => del.mutate()}
      >
        The tag <code className="font-mono">{d.tag}</code> is kept.
      </ConfirmDialog>
    </div>
  );
}

/* ----------------------------------- Wiki ---------------------------------- */

export function WikiIndexPage() {
  const { t, r, canWrite } = useRepo();
  const { api } = useAuth();
  const pages = useQuery({ queryKey: ['wiki', r], queryFn: () => api.listWikiPages(t, r), retry: false });
  const missing = pages.error && (pages.error as { status?: number }).status === 404;
  return (
    <div className="container-narrow py-6">
      <PageHeader
        title="Wiki"
        description="Runbooks, triage guides and conventions for this rule set."
        actions={
          canWrite && (
            <ButtonLink to="new" variant="primary" leadingIcon={PlusIcon}>
              New page
            </ButtonLink>
          )
        }
      />
      {pages.isPending ? (
        <SkeletonRows />
      ) : missing || (pages.data && pages.data.length === 0) ? (
        <Box>
          <Blankslate
            icon={BookIcon}
            title="Welcome to the wiki"
            action={
              canWrite && (
                <ButtonLink to="new" variant="primary">
                  Create the first page
                </ButtonLink>
              )
            }
          >
            Document how analysts should triage alerts from these detections.
          </Blankslate>
        </Box>
      ) : pages.error ? (
        <ErrorState error={pages.error} />
      ) : (
        <Box header={<span className="font-semibold">{pages.data!.length} pages</span>}>
          {pages.data!.map((p) => (
            <Link
              key={p.page}
              to={encodeURIComponent(p.page)}
              className="box-row flex items-center gap-3 hover:bg-subtle"
            >
              <BookIcon size={16} className="text-muted" />
              <span className="flex-1 font-medium">{p.title}</span>
              {p.updatedAt && (
                <span className="text-xs text-muted">
                  updated <RelativeTime iso={p.updatedAt} />
                </span>
              )}
            </Link>
          ))}
        </Box>
      )}
    </div>
  );
}

export function WikiPageView() {
  const { repository, t, r, canWrite } = useRepo();
  const { page = '' } = useParams();
  const isNew = page === 'new';
  const { api } = useAuth();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [edit, setEdit] = useState<{ title: string; content: string; message: string } | null>(
    isNew ? { title: '', content: '', message: '' } : null,
  );
  const [deleting, setDeleting] = useState(false);
  const wiki = useQuery({
    queryKey: ['wiki-page', r, page],
    queryFn: () => api.getWikiPage(t, r, page),
    enabled: !isNew,
  });
  const save = useMutation({
    mutationFn: () =>
      isNew
        ? api.createWikiPage(t, r, {
            title: edit!.title.trim(),
            content: edit!.content,
            message: edit!.message.trim() || undefined,
          })
        : api.updateWikiPage(t, r, page, {
            title: edit!.title.trim(),
            content: edit!.content,
            message: edit!.message.trim() || undefined,
          }),
    onSuccess: (saved) => {
      setEdit(null);
      void qc.invalidateQueries({ queryKey: ['wiki', r] });
      void qc.invalidateQueries({ queryKey: ['wiki-page', r] });
      navigate(`/${repository.fullName}/wiki/${encodeURIComponent(saved.page)}`, { replace: true });
    },
  });
  const del = useMutation({
    mutationFn: () => api.deleteWikiPage(t, r, page),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['wiki', r] });
      navigate(`/${repository.fullName}/wiki`);
    },
  });
  if (!isNew && wiki.isPending) return <PageSpinner />;
  if (!isNew && wiki.error)
    return (
      <div className="container-narrow py-6">
        <ErrorState error={wiki.error} />
      </div>
    );
  return (
    <div className="container-narrow py-6">
      <Breadcrumbs
        items={[
          { label: 'Wiki', to: `/${repository.fullName}/wiki` },
          { label: isNew ? 'New page' : wiki.data!.title },
        ]}
      />
      {edit ? (
        <div className="mt-4 space-y-4">
          <Field label="Title" required>
            <Input
              value={edit.title}
              onChange={(e) => setEdit({ ...edit, title: e.target.value })}
              autoFocus
            />
          </Field>
          <MarkdownEditor
            value={edit.content}
            onChange={(v) => setEdit({ ...edit, content: v })}
            label="Content"
            rows={16}
            placeholder="Write the page in Markdown"
          />
          <Field label="Edit message" hint="Optional, recorded in the wiki history">
            <Input value={edit.message} onChange={(e) => setEdit({ ...edit, message: e.target.value })} />
          </Field>
          {save.error ? <ErrorState error={save.error} /> : null}
          <div className="flex justify-end gap-2">
            <Button onClick={() => (isNew ? navigate(-1) : setEdit(null))}>Cancel</Button>
            <Button
              variant="primary"
              disabled={!edit.title.trim()}
              loading={save.isPending}
              onClick={() => save.mutate()}
            >
              Save page
            </Button>
          </div>
        </div>
      ) : (
        <article className="mt-4">
          <div className="flex items-start gap-2 border-b border-default pb-3">
            <h1 className="min-w-0 flex-1 text-3xl font-semibold">{wiki.data!.title}</h1>
            {canWrite && (
              <>
                <Button
                  size="sm"
                  leadingIcon={PencilIcon}
                  onClick={() =>
                    setEdit({ title: wiki.data!.title, content: wiki.data!.content, message: '' })
                  }
                >
                  Edit
                </Button>
                <Button size="sm" variant="danger" leadingIcon={TrashIcon} onClick={() => setDeleting(true)}>
                  Delete
                </Button>
              </>
            )}
          </div>
          {wiki.data!.updatedAt && (
            <p className="mt-2 text-xs text-muted">
              Last edited <RelativeTime iso={wiki.data!.updatedAt} />
            </p>
          )}
          <div className="mt-5">
            <Markdown source={wiki.data!.content} />
          </div>
        </article>
      )}
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title="Delete this page?"
        confirmLabel="Delete page"
        danger
        pending={del.isPending}
        error={del.error}
        onConfirm={() => del.mutate()}
      />
    </div>
  );
}

/* --------------------------------- Settings -------------------------------- */

export function RepoSettingsLayout() {
  const ctx = useRepo();
  const { repository, canAdmin } = ctx;
  if (!canAdmin) return <Navigate to={`/${repository.fullName}`} replace />;
  const base = `/${repository.fullName}/settings`;
  return (
    <div className="container-app grid gap-8 py-6 md:grid-cols-[240px_1fr]">
      <SideNav
        label="Repository settings"
        groups={[
          { items: [{ to: base, label: 'General', icon: GearIcon, end: true }] },
          {
            title: 'Code and automation',
            items: [{ to: `${base}/branches`, label: 'Branches', icon: ShieldLockIcon }],
          },
          {
            title: 'Danger zone',
            items: [{ to: `${base}/transfer`, label: 'Transfer', icon: RepoPushIcon }],
          },
        ]}
      />
      <div className="min-w-0">
        <Outlet context={ctx} />
      </div>
    </div>
  );
}

export function RepoSettingsGeneralPage() {
  const { repository, t, r } = useRepo();
  const { api } = useAuth();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState(repository.name);
  const [description, setDescription] = useState(repository.description ?? '');
  const [visibility, setVisibility] = useState(repository.visibility);
  const branches = useQuery({
    queryKey: ['branches', r],
    queryFn: () => api.listBranches(t, r, { limit: 100 }),
  });
  const [defaultBranch, setDefaultBranch] = useState(repository.defaultBranch);
  const [confirm, setConfirm] = useState<null | 'archive' | 'delete'>(null);
  const apply = (fullName?: string) => {
    void qc.invalidateQueries({ queryKey: ['repository'] });
    void qc.invalidateQueries({ queryKey: ['repos'] });
    if (fullName && fullName !== repository.fullName) navigate(`/${fullName}/settings`, { replace: true });
  };
  const save = useMutation({
    mutationFn: () =>
      api.updateRepository(t, r, {
        name: name !== repository.name ? name.trim() : undefined,
        description: description.trim(),
        visibility: visibility !== repository.visibility ? visibility : undefined,
        defaultBranch: defaultBranch !== repository.defaultBranch ? defaultBranch : undefined,
      }),
    onSuccess: (repo) => {
      toast.success('Repository updated');
      apply(repo.fullName);
    },
  });
  const archive = useMutation({
    mutationFn: () =>
      repository.status === 'ARCHIVED' ? api.unarchiveRepository(t, r) : api.archiveRepository(t, r),
    onSuccess: () => {
      setConfirm(null);
      apply();
    },
  });
  const del = useMutation({
    mutationFn: () => api.deleteRepository(t, r),
    onSuccess: () => {
      toast.success(`${repository.fullName} deleted`);
      void qc.invalidateQueries({ queryKey: ['repos'] });
      navigate(`/${repository.owner}/repositories`);
    },
  });
  return (
    <div className="space-y-8">
      <PageHeader title="General" />
      <section className="space-y-4">
        <Field label="Repository name">
          <Input value={name} onChange={(e) => setName(e.target.value)} className="max-w-sm" />
        </Field>
        <Field label="Description">
          <Textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <Field label="Default branch" hint="Rules are indexed from the default branch.">
          <Select
            className="max-w-sm"
            value={defaultBranch}
            onChange={(e) => setDefaultBranch(e.target.value)}
          >
            {(branches.data?.items ?? [{ name: repository.defaultBranch }]).map((b) => (
              <option key={b.name} value={b.name}>
                {b.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Visibility">
          <Select
            className="max-w-sm"
            value={visibility}
            onChange={(e) => setVisibility(e.target.value as typeof visibility)}
          >
            <option value="PRIVATE">Private</option>
            <option value="PUBLIC">Public</option>
          </Select>
        </Field>
        {save.error ? <ErrorState error={save.error} /> : null}
        <Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>
          Save changes
        </Button>
      </section>
      <section>
        <h2 className="mb-3 text-xl font-semibold">Danger zone</h2>
        <div className="box divide-y divide-default border-danger/50">
          <div className="flex flex-wrap items-center gap-3 p-4">
            <div className="min-w-0 flex-1">
              <p className="font-semibold">
                {repository.status === 'ARCHIVED' ? 'Unarchive this repository' : 'Archive this repository'}
              </p>
              <p className="text-sm text-muted">Archived repositories are read-only.</p>
            </div>
            <Button variant="danger" leadingIcon={ArchiveIcon} onClick={() => setConfirm('archive')}>
              {repository.status === 'ARCHIVED' ? 'Unarchive' : 'Archive'}
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-3 p-4">
            <div className="min-w-0 flex-1">
              <p className="font-semibold">Delete this repository</p>
              <p className="text-sm text-muted">
                Deletes the Git history, rules index, issues and pull requests.
              </p>
            </div>
            <Button variant="danger" leadingIcon={TrashIcon} onClick={() => setConfirm('delete')}>
              Delete repository
            </Button>
          </div>
        </div>
      </section>
      <ConfirmDialog
        open={confirm === 'archive'}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={repository.status === 'ARCHIVED' ? 'Unarchive repository?' : 'Archive repository?'}
        confirmLabel={repository.status === 'ARCHIVED' ? 'Unarchive' : 'Archive'}
        pending={archive.isPending}
        error={archive.error}
        onConfirm={() => archive.mutate()}
      />
      <ConfirmDialog
        open={confirm === 'delete'}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={`Delete ${repository.fullName}?`}
        confirmLabel="Delete this repository"
        danger
        confirmText={repository.fullName}
        pending={del.isPending}
        error={del.error}
        onConfirm={() => del.mutate()}
      />
    </div>
  );
}

const emptyProtection: BranchProtectionDto = {
  pattern: '',
  requiredApprovals: 1,
  allowDirectPush: false,
  blockOnRejectedReviews: true,
  dismissStaleApprovals: true,
};

export function RepoSettingsBranchesPage() {
  const { repository, t, r } = useRepo();
  const { api } = useAuth();
  const qc = useQueryClient();
  const [edit, setEdit] = useState<BranchProtectionDto | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const rules = useQuery({ queryKey: ['protections', r], queryFn: () => api.listBranchProtections(t, r) });
  const refresh = () => void qc.invalidateQueries({ queryKey: ['protections', r] });
  const save = useMutation({
    mutationFn: () => api.putBranchProtection(t, r, edit!),
    onSuccess: () => {
      setEdit(null);
      refresh();
    },
  });
  const del = useMutation({
    mutationFn: (p: string) => api.deleteBranchProtection(t, r, p),
    onSuccess: () => {
      setDeleting(null);
      refresh();
    },
  });
  return (
    <div>
      <PageHeader
        title="Branch protection"
        description="Require reviews before rule changes reach protected branches."
        actions={
          <Button
            variant="primary"
            onClick={() => setEdit({ ...emptyProtection, pattern: repository.defaultBranch })}
          >
            Add rule
          </Button>
        }
      />
      {rules.isPending ? (
        <SkeletonRows />
      ) : rules.error ? (
        <ErrorState error={rules.error} />
      ) : rules.data.length === 0 ? (
        <Box>
          <Blankslate icon={ShieldLockIcon} title="No branch protection rules">
            Protect the default branch so every detection change is reviewed.
          </Blankslate>
        </Box>
      ) : (
        <Box>
          {rules.data.map((p) => (
            <div key={p.pattern} className="box-row flex flex-wrap items-center gap-3">
              <code className="rounded-md bg-brand-subtle px-1.5 font-mono text-brand-fg">{p.pattern}</code>
              <span className="text-sm text-muted">
                {p.requiredApprovals} approval{p.requiredApprovals === 1 ? '' : 's'}
                {p.allowDirectPush ? ' · direct pushes allowed' : ' · no direct pushes'}
                {p.dismissStaleApprovals ? ' · stale approvals dismissed' : ''}
              </span>
              <div className="ml-auto flex gap-1">
                <Button size="sm" onClick={() => setEdit(p)}>
                  Edit
                </Button>
                <Button
                  size="sm"
                  variant="invisible"
                  leadingIcon={TrashIcon}
                  aria-label={`Delete rule ${p.pattern}`}
                  onClick={() => setDeleting(p.pattern)}
                />
              </div>
            </div>
          ))}
        </Box>
      )}
      <Dialog
        open={!!edit}
        onOpenChange={(o) => !o && setEdit(null)}
        title="Branch protection rule"
        footer={
          <>
            <Button onClick={() => setEdit(null)}>Cancel</Button>
            <Button
              variant="primary"
              disabled={!edit?.pattern.trim()}
              loading={save.isPending}
              onClick={() => save.mutate()}
            >
              Save rule
            </Button>
          </>
        }
      >
        {edit && (
          <div className="space-y-4">
            <Field label="Branch name pattern" required hint="Exact branch name or glob, e.g. release/*">
              <Input
                value={edit.pattern}
                onChange={(e) => setEdit({ ...edit, pattern: e.target.value })}
                className="font-mono"
              />
            </Field>
            <Field label="Required approvals">
              <Input
                type="number"
                min={0}
                max={10}
                value={edit.requiredApprovals}
                onChange={(e) => setEdit({ ...edit, requiredApprovals: Number(e.target.value) })}
                className="w-24"
              />
            </Field>
            <Checkbox
              label="Allow direct pushes"
              description="Members with write access may push without a pull request."
              checked={edit.allowDirectPush}
              onChange={(e) => setEdit({ ...edit, allowDirectPush: e.target.checked })}
            />
            <Checkbox
              label="Block merge on rejected reviews"
              checked={edit.blockOnRejectedReviews}
              onChange={(e) => setEdit({ ...edit, blockOnRejectedReviews: e.target.checked })}
            />
            <Checkbox
              label="Dismiss stale approvals"
              description="New commits invalidate earlier approvals."
              checked={edit.dismissStaleApprovals}
              onChange={(e) => setEdit({ ...edit, dismissStaleApprovals: e.target.checked })}
            />
            {save.error ? <ErrorState error={save.error} /> : null}
          </div>
        )}
      </Dialog>
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Remove protection for ${deleting}?`}
        confirmLabel="Remove"
        danger
        pending={del.isPending}
        error={del.error}
        onConfirm={() => deleting && del.mutate(deleting)}
      />
    </div>
  );
}

export function RepoSettingsTransferPage() {
  const { repository, t, r } = useRepo();
  const { api } = useAuth();
  const navigate = useNavigate();
  const workspaces = useMyWorkspaces().filter((m) => m.tenant.id !== repository.tenantId);
  const [tenantId, setTenantId] = useState(workspaces[0]?.tenant.id ?? '');
  const [confirm, setConfirm] = useState(false);
  const transfer = useMutation({
    mutationFn: async () => {
      const orgs = await api.listOrganizations(tenantId, { limit: 1 });
      if (!orgs.items[0]) throw new Error('The destination workspace has no organization.');
      return api.transferRepository(t, r, { tenantId, organizationId: orgs.items[0].id });
    },
    onSuccess: (repo) => {
      toast.success(`Transferred to ${repo.fullName}`);
      navigate(`/${repo.fullName}`);
    },
  });
  return (
    <div>
      <PageHeader
        title="Transfer ownership"
        description="Move this repository to another workspace you administer. Clone URLs change; old URLs stop working."
      />
      {workspaces.length === 0 ? (
        <Flash variant="info">You are not a member of another workspace.</Flash>
      ) : (
        <div className="max-w-md space-y-4">
          <Field label="Destination workspace">
            <Select value={tenantId} onChange={(e) => setTenantId(e.target.value)}>
              {workspaces.map((m) => (
                <option key={m.tenant.id} value={m.tenant.id}>
                  {m.tenant.name}
                </option>
              ))}
            </Select>
          </Field>
          <Button variant="danger" leadingIcon={RepoPushIcon} onClick={() => setConfirm(true)}>
            Transfer repository
          </Button>
        </div>
      )}
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={`Transfer ${repository.fullName}?`}
        confirmLabel="Transfer"
        danger
        confirmText={repository.name}
        pending={transfer.isPending}
        error={transfer.error}
        onConfirm={() => transfer.mutate()}
      >
        Integrations and deployments of the current workspace no longer apply to it.
      </ConfirmDialog>
    </div>
  );
}
