import {
  GraphIcon,
  LockIcon,
  PeopleIcon,
  PersonAddIcon,
  PlugIcon,
  RepoIcon,
  RocketIcon,
  ShieldCheckIcon,
  SyncIcon,
  TrashIcon,
} from '@primer/octicons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { Button, ButtonLink } from '@/components/ui/Button';
import { Avatar, Box, Label, RelativeTime } from '@/components/ui/Display';
import { Blankslate, ErrorState, Flash, SkeletonRows } from '@/components/ui/Feedback';
import { Checkbox, Field, Input, SearchInput, Select, Textarea, fieldError } from '@/components/ui/Form';
import { LoadMore, PageHeader, SectionHeader } from '@/components/ui/Navigation';
import { ConfirmDialog, Dialog } from '@/components/ui/Overlay';
import { useAuth } from '@/lib/auth/AuthProvider';
import { useCursorList } from '@/lib/useCursorList';
import { useWs } from '@/lib/workspace';
import type { MemberDto, RepositoryDto } from '@/lib/api/types';

export function RepositoryRow({ repo }: { repo: RepositoryDto }) {
  return (
    <div className="box-row flex flex-wrap items-start gap-3 py-4">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <Link to={`/${repo.fullName}`} className="text-lg font-semibold text-brand-fg hover:underline">
            {repo.name}
          </Link>
          <Label icon={repo.visibility === 'PRIVATE' ? LockIcon : undefined}>
            {repo.visibility === 'PRIVATE' ? 'Private' : 'Public'}
          </Label>
          {repo.status === 'ARCHIVED' && <Label tone="warning">Archived</Label>}
          {repo.forkedFromId && <Label tone="info">Fork</Label>}
        </div>
        {repo.description && <p className="mt-1 text-muted">{repo.description}</p>}
        <p className="mt-2 text-xs text-muted">
          Default branch <code className="font-mono">{repo.defaultBranch}</code> · Updated{' '}
          <RelativeTime iso={repo.updatedAt} />
        </p>
      </div>
    </div>
  );
}

export function WorkspaceOverviewPage() {
  const ws = useWs();
  const { api } = useAuth();
  const repos = useQuery({
    queryKey: ['repos', ws.o, 'overview'],
    queryFn: () => api.listRepositories(ws.t, ws.o, { limit: 6 }),
  });
  const usage = useQuery({ queryKey: ['usage', ws.t], queryFn: () => api.getUsage(ws.t), retry: false });
  const shortcuts = [
    {
      to: 'rules',
      icon: ShieldCheckIcon,
      title: 'Search rules',
      text: 'Find detections across all repositories',
    },
    { to: 'coverage', icon: GraphIcon, title: 'ATT&CK coverage', text: 'See which techniques you detect' },
    { to: 'conversions/new', icon: SyncIcon, title: 'Convert a query', text: 'XQL, SPL and KQL' },
    { to: 'deployments', icon: RocketIcon, title: 'Deployments', text: 'Requests, approvals and history' },
    { to: 'integrations', icon: PlugIcon, title: 'Integrations', text: 'Splunk and Cortex XSIAM' },
    { to: 'people', icon: PeopleIcon, title: 'People', text: 'Members and their roles' },
  ];
  return (
    <div className="container-app py-8">
      <div className="mb-8 flex flex-wrap items-center gap-4">
        <Avatar name={ws.tenant.name} size={64} square />
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-semibold">{ws.tenant.name}</h1>
          <p className="text-muted">
            <span className="font-mono">{ws.organization.slug}</span> ·{' '}
            {ws.tenant.kind === 'INDIVIDUAL'
              ? 'Personal workspace'
              : ws.tenant.kind === 'ENTERPRISE'
                ? 'Enterprise workspace'
                : 'Team workspace'}
          </p>
          {ws.organization.description && <p className="mt-1">{ws.organization.description}</p>}
        </div>
        <ButtonLink to="new" variant="primary" leadingIcon={RepoIcon}>
          New repository
        </ButtonLink>
      </div>
      <div className="grid gap-8 lg:grid-cols-[1fr_320px]">
        <div className="space-y-8">
          <section>
            <SectionHeader
              title="Repositories"
              actions={
                <Link to="repositories" className="link text-sm">
                  View all
                </Link>
              }
            />
            {repos.isPending ? (
              <SkeletonRows rows={3} />
            ) : repos.error ? (
              <ErrorState error={repos.error} />
            ) : repos.data.items.length === 0 ? (
              <Box>
                <Blankslate
                  icon={RepoIcon}
                  title="No repositories yet"
                  action={
                    <ButtonLink to="new" variant="primary">
                      Create repository
                    </ButtonLink>
                  }
                >
                  Repositories hold your detection rules as code.
                </Blankslate>
              </Box>
            ) : (
              <div className="grid gap-4 md:grid-cols-2">
                {repos.data.items.map((r) => (
                  <Link key={r.id} to={`/${r.fullName}`} className="box block p-4 hover:border-brand/60">
                    <div className="flex items-center gap-2">
                      <RepoIcon size={16} className="text-muted" />
                      <span className="truncate font-semibold text-brand-fg">{r.name}</span>
                      <Label className="ml-auto">{r.visibility === 'PRIVATE' ? 'Private' : 'Public'}</Label>
                    </div>
                    <p className="mt-2 line-clamp-2 min-h-10 text-sm text-muted">
                      {r.description || 'No description'}
                    </p>
                    <p className="mt-2 text-xs text-muted">
                      Updated <RelativeTime iso={r.updatedAt} />
                    </p>
                  </Link>
                ))}
              </div>
            )}
          </section>
          <section>
            <SectionHeader title="Work in this workspace" />
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {shortcuts.map(({ to, icon: I, title, text }) => (
                <Link key={to} to={to} className="box flex gap-3 p-4 hover:border-brand/60">
                  <I size={20} className="mt-0.5 text-brand-fg" />
                  <div>
                    <p className="font-semibold">{title}</p>
                    <p className="text-sm text-muted">{text}</p>
                  </div>
                </Link>
              ))}
            </div>
          </section>
        </div>
        <aside className="space-y-4">
          <Box header={<span className="font-semibold">Plan usage</span>}>
            {usage.data ? (
              <ul className="space-y-3 p-4 text-sm">
                {usage.data.items.slice(0, 5).map((u) => (
                  <li key={u.key}>
                    <div className="flex justify-between">
                      <span>{u.description}</span>
                      <span className="text-muted">
                        {u.used}
                        {u.limit >= 0 ? ` / ${u.limit}` : ''}
                      </span>
                    </div>
                  </li>
                ))}
                {ws.can('subscription.read') && (
                  <li>
                    <Link to="settings/billing" className="link">
                      Billing & usage
                    </Link>
                  </li>
                )}
              </ul>
            ) : (
              <p className="p-4 text-sm text-muted">Usage is visible to workspace administrators.</p>
            )}
          </Box>
          <Box header={<span className="font-semibold">Your roles</span>}>
            <div className="flex flex-wrap gap-1.5 p-4">
              {ws.can.roles.length ? (
                ws.can.roles.map((r) => <Label key={r}>{r}</Label>)
              ) : (
                <span className="text-sm text-muted">Member</span>
              )}
            </div>
          </Box>
        </aside>
      </div>
    </div>
  );
}

export function RepositoriesPage() {
  const ws = useWs();
  const { api } = useAuth();
  const [filter, setFilter] = useState('');
  const [visibility, setVisibility] = useState('');
  const list = useCursorList(['repos', ws.o, 'list'], (cursor) =>
    api.listRepositories(ws.t, ws.o, { limit: 50, cursor }),
  );
  const items = list.items.filter(
    (r) =>
      (r.name.toLowerCase().includes(filter.toLowerCase()) ||
        (r.description ?? '').toLowerCase().includes(filter.toLowerCase())) &&
      (!visibility || r.visibility === visibility || (visibility === 'ARCHIVED' && r.status === 'ARCHIVED')),
  );
  return (
    <div className="container-narrow py-8">
      <div className="mb-4 flex flex-wrap gap-2">
        <SearchInput
          className="min-w-[220px] flex-1"
          placeholder="Find a repository…"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          aria-label="Find a repository"
        />
        <Select
          className="w-auto"
          value={visibility}
          onChange={(e) => setVisibility(e.target.value)}
          aria-label="Type"
        >
          <option value="">All</option>
          <option value="PUBLIC">Public</option>
          <option value="PRIVATE">Private</option>
          <option value="ARCHIVED">Archived</option>
        </Select>
        <ButtonLink to="../new" relative="path" variant="primary" leadingIcon={RepoIcon}>
          New
        </ButtonLink>
      </div>
      {list.isPending ? (
        <SkeletonRows />
      ) : list.error ? (
        <ErrorState error={list.error} />
      ) : items.length === 0 ? (
        <Box>
          <Blankslate
            icon={RepoIcon}
            title={list.items.length ? 'No repositories match' : 'No repositories yet'}
          >
            {list.items.length
              ? 'Try a different filter.'
              : 'Create a repository to start writing detections as code.'}
          </Blankslate>
        </Box>
      ) : (
        <div className="border-t border-default">
          {items.map((r) => (
            <div key={r.id} className="border-b border-default">
              <RepositoryRow repo={r} />
            </div>
          ))}
        </div>
      )}
      <LoadMore {...list.loadMore} />
    </div>
  );
}

export function NewRepositoryPage() {
  const ws = useWs();
  const { api } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [visibility, setVisibility] = useState<'PRIVATE' | 'PUBLIC'>('PRIVATE');
  const [autoInit, setAutoInit] = useState(true);
  const create = useMutation({
    mutationFn: () =>
      api.createRepository(ws.t, ws.o, {
        name: name.trim(),
        description: description.trim() || undefined,
        visibility,
        autoInit,
      }),
    onSuccess: (repo) => {
      void qc.invalidateQueries({ queryKey: ['repos', ws.o] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      toast.success(`Created ${repo.fullName}`);
      navigate(`/${repo.fullName}`);
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate();
  };
  const valid = /^[A-Za-z0-9._-]{1,100}$/.test(name) && !name.startsWith('.');
  return (
    <div className="container-narrow max-w-[720px] py-8">
      <PageHeader
        title="Create a new repository"
        description="A repository holds detection rules (sep.detection/v1 or Sigma YAML) and their history."
      />
      <form onSubmit={submit} className="space-y-6">
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Owner" className="w-56">
            <Input value={ws.organization.slug} disabled />
          </Field>
          <span className="pb-1.5 text-xl text-muted">/</span>
          <Field
            label="Repository name"
            required
            className="min-w-[220px] flex-1"
            error={fieldError(create.error, 'name')}
            hint="Letters, digits, '.', '-' and '_'"
          >
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoFocus
              placeholder="windows-detections"
            />
          </Field>
        </div>
        <Field label="Description" hint="Optional">
          <Textarea
            rows={2}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            maxLength={350}
          />
        </Field>
        <fieldset className="space-y-3 border-y border-default py-5">
          <legend className="sr-only">Visibility</legend>
          {(['PRIVATE', 'PUBLIC'] as const).map((v) => (
            <label key={v} className="flex cursor-pointer items-start gap-3">
              <input
                type="radio"
                name="visibility"
                checked={visibility === v}
                onChange={() => setVisibility(v)}
                className="mt-1 accent-[var(--brand)]"
              />
              <span>
                <span className="font-semibold">{v === 'PRIVATE' ? 'Private' : 'Public'}</span>
                <span className="block text-sm text-muted">
                  {v === 'PRIVATE'
                    ? 'Only workspace members with access can see this repository.'
                    : 'Signed-in users of the platform can find and read its rules. You choose who can write.'}
                </span>
              </span>
            </label>
          ))}
        </fieldset>
        <Checkbox
          label="Initialize with a README"
          description="Creates the default branch so you can clone immediately."
          checked={autoInit}
          onChange={(e) => setAutoInit(e.target.checked)}
        />
        {create.error && !fieldError(create.error, 'name') ? <ErrorState error={create.error} /> : null}
        <div className="flex justify-end border-t border-default pt-5">
          <Button type="submit" variant="primary" disabled={!valid} loading={create.isPending}>
            Create repository
          </Button>
        </div>
      </form>
    </div>
  );
}

export function PeoplePage() {
  const ws = useWs();
  const { api, me } = useAuth();
  const qc = useQueryClient();
  const [filter, setFilter] = useState('');
  const [inviteOpen, setInviteOpen] = useState(false);
  const [username, setUsername] = useState('');
  const [removing, setRemoving] = useState<MemberDto | null>(null);
  const canManage = ws.can('tenant.members.manage');
  const list = useCursorList(['members', ws.t], (cursor) => api.listMembers(ws.t, { limit: 100, cursor }));
  const add = useMutation({
    mutationFn: () => api.addMember(ws.t, { username: username.trim() }),
    onSuccess: (m) => {
      toast.success(`${m.user.username} was added`);
      setInviteOpen(false);
      setUsername('');
      void qc.invalidateQueries({ queryKey: ['members', ws.t] });
    },
  });
  const remove = useMutation({
    mutationFn: (userId: string) => api.removeMember(ws.t, userId),
    onSuccess: () => {
      toast.success('Member removed');
      setRemoving(null);
      void qc.invalidateQueries({ queryKey: ['members', ws.t] });
    },
  });
  const items = list.items.filter((m) =>
    `${m.user.username} ${m.user.displayName ?? ''}`.toLowerCase().includes(filter.toLowerCase()),
  );
  if (ws.tenant.kind === 'INDIVIDUAL') {
    return (
      <div className="container-narrow py-8">
        <Blankslate
          icon={PeopleIcon}
          title="Personal workspaces have one member"
          action={
            <ButtonLink to="/new/workspace" variant="primary">
              Create a team workspace
            </ButtonLink>
          }
        >
          Invite colleagues by creating a team workspace.
        </Blankslate>
      </div>
    );
  }
  return (
    <div className="container-narrow py-8">
      <PageHeader
        title="People"
        description={`${list.items.length} member${list.items.length === 1 ? '' : 's'} of ${ws.tenant.name}`}
        actions={
          canManage && (
            <Button variant="primary" leadingIcon={PersonAddIcon} onClick={() => setInviteOpen(true)}>
              Add member
            </Button>
          )
        }
      />
      <SearchInput
        className="mb-4"
        placeholder="Find a member…"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        aria-label="Find a member"
      />
      {list.isPending ? (
        <SkeletonRows />
      ) : list.error ? (
        <ErrorState error={list.error} />
      ) : (
        <Box>
          {items.map((m) => (
            <div key={m.user.id} className="box-row flex items-center gap-3">
              <Avatar name={m.user.displayName || m.user.username} size={32} />
              <div className="min-w-0 flex-1">
                <p className="font-semibold">{m.user.displayName || m.user.username}</p>
                <p className="text-xs text-muted">
                  @{m.user.username} · joined <RelativeTime iso={m.joinedAt} />
                </p>
              </div>
              <div className="flex flex-wrap justify-end gap-1">
                {m.status === 'SUSPENDED' && <Label tone="warning">Suspended</Label>}
                {m.roles.map((r) => (
                  <Label key={r.id} tone={r.roleKey === 'tenant.owner' ? 'brand' : 'neutral'}>
                    {r.roleKey}
                  </Label>
                ))}
              </div>
              {canManage && m.user.id !== me?.id && (
                <Button
                  size="sm"
                  variant="invisible"
                  leadingIcon={TrashIcon}
                  aria-label={`Remove ${m.user.username}`}
                  onClick={() => setRemoving(m)}
                />
              )}
            </div>
          ))}
        </Box>
      )}
      <LoadMore {...list.loadMore} />
      {canManage && (
        <p className="mt-4 text-sm text-muted">
          Roles are managed in{' '}
          <Link to="../settings/roles" relative="path" className="link">
            Settings → Roles
          </Link>
          .
        </p>
      )}
      <Dialog
        open={inviteOpen}
        onOpenChange={setInviteOpen}
        title="Add a member"
        description="The person must have signed in to the platform at least once."
        footer={
          <>
            <Button onClick={() => setInviteOpen(false)}>Cancel</Button>
            <Button
              variant="primary"
              loading={add.isPending}
              disabled={!username.trim()}
              onClick={() => add.mutate()}
            >
              Add member
            </Button>
          </>
        }
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            add.mutate();
          }}
          className="space-y-3"
        >
          <Field label="Username" required error={fieldError(add.error, 'username')}>
            <Input value={username} onChange={(e) => setUsername(e.target.value)} autoFocus />
          </Field>
          {add.error && !fieldError(add.error, 'username') ? <ErrorState error={add.error} /> : null}
          <Flash variant="info">
            New members get the workspace member role. Assign more in Settings → Roles.
          </Flash>
        </form>
      </Dialog>
      <ConfirmDialog
        open={!!removing}
        onOpenChange={(o) => !o && setRemoving(null)}
        title={`Remove ${removing?.user.username}?`}
        confirmLabel="Remove member"
        danger
        pending={remove.isPending}
        error={remove.error}
        onConfirm={() => removing && remove.mutate(removing.user.id)}
      >
        They lose access to all repositories and resources of this workspace.
      </ConfirmDialog>
    </div>
  );
}
