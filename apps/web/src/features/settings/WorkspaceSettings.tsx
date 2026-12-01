import {
  BriefcaseIcon,
  CreditCardIcon,
  GearIcon,
  KeyIcon,
  LogIcon,
  PeopleIcon,
  PlusIcon,
  RocketIcon,
  ShieldLockIcon,
  SyncIcon,
  TrashIcon,
  WebhookIcon,
  CheckCircleFillIcon,
  XCircleFillIcon,
} from '@primer/octicons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, Navigate, Outlet, useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { Button, ButtonLink } from '@/components/ui/Button';
import { Avatar, Box, KeyValue, Label, RelativeTime } from '@/components/ui/Display';
import { Blankslate, ErrorState, Flash, PageSpinner, SkeletonRows } from '@/components/ui/Feedback';
import { Checkbox, Field, Input, Select, Textarea, fieldError, toSlug } from '@/components/ui/Form';
import { Breadcrumbs, LoadMore, PageHeader, SideNav } from '@/components/ui/Navigation';
import { ConfirmDialog, Dialog, SecretDialog } from '@/components/ui/Overlay';
import { isStatus } from '@/lib/api/client';
import type { ApiKeyDto, WebhookDto } from '@/lib/api/types';
import { useAuth } from '@/lib/auth/AuthProvider';
import { useCursorList } from '@/lib/useCursorList';
import { useWs, type WorkspaceContext } from '@/lib/workspace';

export function WorkspaceSettingsLayout() {
  const ws = useWs();
  const base = `/${ws.organization.slug}/settings`;
  const admin = ws.can('tenant.settings.manage') || ws.can('tenant.members.manage');
  if (!admin) return <Navigate to={`/${ws.organization.slug}`} replace />;
  return (
    <div className="container-app grid gap-8 py-6 md:grid-cols-[240px_1fr]">
      <SideNav
        label="Workspace settings"
        groups={[
          { items: [{ to: base, label: 'General', icon: GearIcon, end: true }] },
          {
            title: 'Access',
            items: [
              { to: `/${ws.organization.slug}/people`, label: 'Members', icon: PeopleIcon },
              { to: `${base}/roles`, label: 'Roles', icon: BriefcaseIcon, hidden: !ws.can('role.assign') },
              {
                to: `${base}/service-accounts`,
                label: 'Service accounts',
                icon: KeyIcon,
                hidden: !ws.can('service_account.manage'),
              },
            ],
          },
          {
            title: 'Deployments',
            items: [
              { to: `${base}/deployment-policy`, label: 'Approval policy', icon: RocketIcon },
              {
                to: `${base}/webhooks`,
                label: 'Webhooks',
                icon: WebhookIcon,
                hidden: !ws.can('webhook.read'),
              },
            ],
          },
          {
            title: 'Security',
            items: [
              {
                to: `${base}/security`,
                label: 'Authentication policy',
                icon: ShieldLockIcon,
                hidden: !ws.can('tenant.security.manage'),
              },
              {
                to: `${base}/sso`,
                label: 'Single sign-on',
                icon: KeyIcon,
                hidden: !ws.can('tenant.sso.manage'),
              },
              {
                to: `${base}/scim`,
                label: 'SCIM provisioning',
                icon: SyncIcon,
                hidden: !ws.can('tenant.scim.manage'),
              },
              {
                to: `${base}/audit-log`,
                label: 'Audit log',
                icon: LogIcon,
                hidden: !ws.can('tenant.audit.read'),
              },
            ],
          },
          {
            title: 'Billing',
            items: [
              {
                to: `${base}/billing`,
                label: 'Plan & usage',
                icon: CreditCardIcon,
                hidden: !ws.can('subscription.read'),
              },
            ],
          },
        ]}
      />
      <div className="min-w-0">
        <Outlet context={ws} />
      </div>
    </div>
  );
}

/* --------------------------------- General --------------------------------- */

export function GeneralSettingsPage() {
  const ws = useWs();
  const { api } = useAuth();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState(ws.tenant.name);
  const [description, setDescription] = useState(ws.organization.description ?? '');
  const [slug, setSlug] = useState(ws.organization.slug);
  const [confirmRename, setConfirmRename] = useState(false);
  const save = useMutation({
    mutationFn: async () => {
      await api.updateTenant(ws.t, { name: name.trim() });
      await api.updateOrganization(ws.t, ws.o, {
        name: name.trim(),
        description: description.trim() || null,
      });
    },
    onSuccess: () => {
      toast.success('Workspace updated');
      void qc.invalidateQueries({ queryKey: ['me'] });
      void qc.invalidateQueries({ queryKey: ['workspace'] });
    },
  });
  const rename = useMutation({
    mutationFn: () => api.renameOrganization(ws.t, ws.o, { slug }),
    onSuccess: async (org) => {
      await qc.invalidateQueries({ queryKey: ['me'] });
      await qc.invalidateQueries({ queryKey: ['workspace'] });
      toast.success(`Renamed to ${org.slug}`);
      navigate(`/${org.slug}/settings`, { replace: true });
    },
  });
  return (
    <div className="space-y-10">
      <PageHeader title="General" />
      <section className="max-w-xl space-y-4">
        <Field label="Workspace name">
          <Input value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Description">
          <Textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        {save.error ? <ErrorState error={save.error} /> : null}
        <Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>
          Save
        </Button>
      </section>
      <section className="max-w-xl space-y-3">
        <h2 className="text-lg font-semibold">URL namespace</h2>
        <p className="text-sm text-muted">
          Repositories are reached at <code className="font-mono">/{ws.organization.slug}/…</code>. Renaming
          updates clone URLs; existing clones must update their remote.
        </p>
        <div className="flex gap-2">
          <Input
            value={slug}
            onChange={(e) => setSlug(toSlug(e.target.value))}
            className="max-w-xs font-mono"
            aria-label="Namespace"
          />
          <Button disabled={slug === ws.organization.slug || !slug} onClick={() => setConfirmRename(true)}>
            Rename
          </Button>
        </div>
        {fieldError(rename.error, 'slug') && (
          <p className="text-sm text-danger">{fieldError(rename.error, 'slug')}</p>
        )}
      </section>
      <section className="max-w-xl">
        <h2 className="mb-2 text-lg font-semibold">Workspace</h2>
        <KeyValue
          items={[
            { label: 'Type', value: ws.tenant.kind.toLowerCase() },
            { label: 'Status', value: ws.tenant.status.toLowerCase() },
            { label: 'Created', value: <RelativeTime iso={ws.tenant.createdAt} /> },
            { label: 'Workspace ID', value: <code className="font-mono text-xs">{ws.tenant.id}</code> },
          ]}
        />
      </section>
      <ConfirmDialog
        open={confirmRename}
        onOpenChange={setConfirmRename}
        title={`Rename to “${slug}”?`}
        confirmLabel="Rename namespace"
        pending={rename.isPending}
        error={rename.error}
        onConfirm={() => rename.mutate()}
      >
        Clone URLs change to <code className="font-mono">/{slug}/…</code>.
      </ConfirmDialog>
    </div>
  );
}

/* ---------------------------------- Roles ---------------------------------- */

export function RolesSettingsPage() {
  const ws = useWs();
  const { api, roles } = useAuth();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({
    roleKey: 'tenant.member',
    principalType: 'user' as 'user' | 'team',
    principalId: '',
    scopeType: 'TENANT',
    scopeId: ws.t,
  });
  const [deleting, setDeleting] = useState<string | null>(null);
  const assignments = useCursorList(['role-assignments', ws.t], (cursor) =>
    api.listRoleAssignments(ws.t, { limit: 100, cursor }),
  );
  const members = useQuery({
    queryKey: ['members', ws.t, 'all'],
    queryFn: () => api.listMembers(ws.t, { limit: 100 }),
  });
  const teams = useQuery({
    queryKey: ['teams', ws.o, 'all'],
    queryFn: () => api.listTeams(ws.t, ws.o, { limit: 100 }),
  });
  const repos = useQuery({
    queryKey: ['repos', ws.o, 'all'],
    queryFn: () => api.listRepositories(ws.t, ws.o, { limit: 100 }),
  });
  const role = roles.find((r) => r.key === form.roleKey);
  const scope = role?.scope ?? 'TENANT';
  const scopeId = scope === 'TENANT' ? ws.t : scope === 'ORGANIZATION' ? ws.o : form.scopeId;
  const create = useMutation({
    mutationFn: () =>
      api.createRoleAssignment(ws.t, {
        roleKey: form.roleKey,
        principalType: form.principalType,
        principalId: form.principalId,
        scopeType: scope,
        scopeId,
      }),
    onSuccess: () => {
      toast.success('Role assigned');
      setOpen(false);
      void qc.invalidateQueries({ queryKey: ['role-assignments', ws.t] });
      void qc.invalidateQueries({ queryKey: ['members', ws.t] });
    },
  });
  const del = useMutation({
    mutationFn: (id: string) => api.deleteRoleAssignment(ws.t, id),
    onSuccess: () => {
      setDeleting(null);
      void qc.invalidateQueries({ queryKey: ['role-assignments', ws.t] });
    },
  });
  const principal = (type: string, id: string) =>
    type === 'team'
      ? (teams.data?.items.find((t) => t.id === id)?.name ?? 'Team')
      : (members.data?.items.find((m) => m.user.id === id)?.user.username ?? 'User');
  const scopeName = (a: { scope: string; repositoryId: string | null; teamId: string | null }) =>
    a.scope === 'REPOSITORY'
      ? (repos.data?.items.find((r) => r.id === a.repositoryId)?.name ?? 'repository')
      : a.scope === 'TEAM'
        ? (teams.data?.items.find((t) => t.id === a.teamId)?.name ?? 'team')
        : a.scope.toLowerCase();
  return (
    <div>
      <PageHeader
        title="Roles"
        description="Grant roles to members and teams at workspace, organization, team or repository scope."
        actions={
          <Button variant="primary" leadingIcon={PlusIcon} onClick={() => setOpen(true)}>
            Assign role
          </Button>
        }
      />
      {assignments.isPending ? (
        <SkeletonRows />
      ) : assignments.error ? (
        <ErrorState error={assignments.error} />
      ) : (
        <Box>
          {assignments.items.map((a) => (
            <div key={a.id} className="box-row flex flex-wrap items-center gap-3">
              <Avatar
                name={principal(a.principalType, a.principalId)}
                size={24}
                square={a.principalType === 'team'}
              />
              <span className="font-medium">{principal(a.principalType, a.principalId)}</span>
              {a.principalType === 'team' && <Label>team</Label>}
              <Label tone="brand">{roles.find((r) => r.key === a.roleKey)?.name ?? a.roleKey}</Label>
              <span className="text-sm text-muted">on {scopeName(a)}</span>
              <span className="ml-auto text-xs text-muted">
                <RelativeTime iso={a.createdAt} />
              </span>
              <Button
                size="sm"
                variant="invisible"
                leadingIcon={TrashIcon}
                aria-label="Remove assignment"
                onClick={() => setDeleting(a.id)}
              />
            </div>
          ))}
        </Box>
      )}
      <LoadMore {...assignments.loadMore} />
      <section className="mt-8">
        <h2 className="mb-2 font-semibold">Role catalogue</h2>
        <div className="grid gap-3 md:grid-cols-2">
          {roles.map((r) => (
            <details key={r.key} className="box p-4">
              <summary className="cursor-pointer list-none">
                <span className="font-semibold">{r.name}</span>{' '}
                <Label className="ml-1">{r.scope.toLowerCase()}</Label>
                <p className="mt-1 text-sm text-muted">{r.description}</p>
              </summary>
              <div className="mt-3 flex flex-wrap gap-1">
                {r.permissions.map((p) => (
                  <code key={p} className="rounded bg-subtle px-1.5 py-0.5 font-mono text-[11px]">
                    {p}
                  </code>
                ))}
              </div>
            </details>
          ))}
        </div>
      </section>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="Assign a role"
        footer={
          <>
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              variant="primary"
              disabled={!form.principalId || (['TEAM', 'REPOSITORY'].includes(scope) && !form.scopeId)}
              loading={create.isPending}
              onClick={() => create.mutate()}
            >
              Assign
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Role" hint={role?.description}>
            <Select
              value={form.roleKey}
              onChange={(e) => setForm({ ...form, roleKey: e.target.value, scopeId: '' })}
            >
              {roles
                .filter((r) => r.key !== 'tenant.owner')
                .map((r) => (
                  <option key={r.key} value={r.key}>
                    {r.name} ({r.scope.toLowerCase()})
                  </option>
                ))}
            </Select>
          </Field>
          <div className="grid gap-4 sm:grid-cols-[140px_1fr]">
            <Field label="Grant to">
              <Select
                value={form.principalType}
                onChange={(e) =>
                  setForm({ ...form, principalType: e.target.value as 'user' | 'team', principalId: '' })
                }
              >
                <option value="user">Member</option>
                <option value="team">Team</option>
              </Select>
            </Field>
            <Field label={form.principalType === 'user' ? 'Member' : 'Team'}>
              <Select
                value={form.principalId}
                onChange={(e) => setForm({ ...form, principalId: e.target.value })}
              >
                <option value="">Select…</option>
                {form.principalType === 'user'
                  ? (members.data?.items ?? []).map((m) => (
                      <option key={m.user.id} value={m.user.id}>
                        {m.user.username}
                      </option>
                    ))
                  : (teams.data?.items ?? []).map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
              </Select>
            </Field>
          </div>
          {scope === 'REPOSITORY' && (
            <Field label="Repository">
              <Select value={form.scopeId} onChange={(e) => setForm({ ...form, scopeId: e.target.value })}>
                <option value="">Select…</option>
                {(repos.data?.items ?? []).map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          {scope === 'TEAM' && (
            <Field label="Team">
              <Select value={form.scopeId} onChange={(e) => setForm({ ...form, scopeId: e.target.value })}>
                <option value="">Select…</option>
                {(teams.data?.items ?? []).map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          {create.error ? <ErrorState error={create.error} /> : null}
        </div>
      </Dialog>
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title="Remove this role assignment?"
        confirmLabel="Remove"
        danger
        pending={del.isPending}
        error={del.error}
        onConfirm={() => deleting && del.mutate(deleting)}
      />
    </div>
  );
}

/* ----------------------------- Service accounts ---------------------------- */

export function ServiceAccountsPage() {
  const ws = useWs();
  const { api } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const list = useQuery({
    queryKey: ['service-accounts', ws.t],
    queryFn: () => api.listServiceAccounts(ws.t),
  });
  const create = useMutation({
    mutationFn: () =>
      api.createServiceAccount(ws.t, { name: name.trim(), description: description.trim() || undefined }),
    onSuccess: (sa) => navigate(sa.id),
  });
  return (
    <div>
      <PageHeader
        title="Service accounts"
        description="Non-human identities for CI pipelines and automation. They authenticate with API keys and only access this workspace."
        actions={
          <Button variant="primary" leadingIcon={PlusIcon} onClick={() => setOpen(true)}>
            New service account
          </Button>
        }
      />
      {list.isPending ? (
        <SkeletonRows />
      ) : list.error ? (
        <ErrorState
          error={list.error}
          title={
            isStatus(list.error, 402) || isStatus(list.error, 403)
              ? 'Not available on your plan or role'
              : undefined
          }
        />
      ) : list.data.items.length === 0 ? (
        <Box>
          <Blankslate icon={KeyIcon} title="No service accounts">
            Create one for each pipeline or integration so access can be revoked individually.
          </Blankslate>
        </Box>
      ) : (
        <Box>
          {list.data.items.map((sa) => (
            <Link key={sa.id} to={sa.id} className="box-row flex items-center gap-3 hover:bg-subtle">
              <Avatar name={sa.name} size={28} square />
              <div className="min-w-0 flex-1">
                <p className="font-semibold">{sa.name}</p>
                <p className="text-xs text-muted">
                  @{sa.username}
                  {sa.description ? ` · ${sa.description}` : ''}
                </p>
              </div>
              <Label tone={sa.status === 'ACTIVE' ? 'success' : 'neutral'}>{sa.status.toLowerCase()}</Label>
            </Link>
          ))}
        </Box>
      )}
      <p className="mt-4 text-sm text-muted">
        Grant roles to service accounts in{' '}
        <Link to="../roles" relative="path" className="link">
          Roles
        </Link>
        .
      </p>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="New service account"
        footer={
          <>
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              variant="primary"
              disabled={!name.trim()}
              loading={create.isPending}
              onClick={() => create.mutate()}
            >
              Create
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Name" required>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="ci-deploy" autoFocus />
          </Field>
          <Field label="Description">
            <Input value={description} onChange={(e) => setDescription(e.target.value)} />
          </Field>
          {create.error ? <ErrorState error={create.error} /> : null}
        </div>
      </Dialog>
    </div>
  );
}

export function ServiceAccountDetailPage() {
  const ws = useWs();
  const { serviceAccountId = '' } = useParams();
  const { api } = useAuth();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [keyOpen, setKeyOpen] = useState(false);
  const [keyName, setKeyName] = useState('');
  const [expires, setExpires] = useState('90');
  const [secret, setSecret] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<null | 'delete' | { revoke: ApiKeyDto } | { rotate: ApiKeyDto }>(
    null,
  );
  const sa = useQuery({
    queryKey: ['service-account', serviceAccountId],
    queryFn: () => api.getServiceAccount(ws.t, serviceAccountId),
  });
  const keys = useQuery({
    queryKey: ['api-keys', serviceAccountId],
    queryFn: () => api.listApiKeys(ws.t, serviceAccountId),
  });
  const refresh = () => void qc.invalidateQueries({ queryKey: ['api-keys', serviceAccountId] });
  const create = useMutation({
    mutationFn: () =>
      api.createApiKey(ws.t, serviceAccountId, {
        name: keyName.trim(),
        expiresInDays: expires ? Number(expires) : undefined,
      }),
    onSuccess: (k) => {
      setKeyOpen(false);
      setKeyName('');
      setSecret(k.key ?? null);
      refresh();
    },
  });
  const rotate = useMutation({
    mutationFn: (k: ApiKeyDto) => api.rotateApiKey(ws.t, serviceAccountId, k.id, 24),
    onSuccess: (k) => {
      setConfirm(null);
      setSecret(k.key ?? null);
      refresh();
    },
  });
  const revoke = useMutation({
    mutationFn: (k: ApiKeyDto) => api.revokeApiKey(ws.t, serviceAccountId, k.id),
    onSuccess: () => {
      setConfirm(null);
      refresh();
    },
  });
  const toggle = useMutation({
    mutationFn: () =>
      api.updateServiceAccount(ws.t, serviceAccountId, {
        status: sa.data!.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE',
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['service-account', serviceAccountId] }),
  });
  const del = useMutation({
    mutationFn: () => api.deleteServiceAccount(ws.t, serviceAccountId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['service-accounts', ws.t] });
      navigate('..', { relative: 'path' });
    },
  });
  if (sa.isPending) return <PageSpinner />;
  if (sa.error) return <ErrorState error={sa.error} />;
  const s = sa.data;
  return (
    <div>
      <Breadcrumbs
        items={[
          { label: 'Service accounts', to: `/${ws.organization.slug}/settings/service-accounts` },
          { label: s.name },
        ]}
      />
      <div className="mt-4">
        <PageHeader
          title={s.name}
          description={`@${s.username}${s.description ? ` · ${s.description}` : ''}`}
          actions={
            <>
              <Button loading={toggle.isPending} onClick={() => toggle.mutate()}>
                {s.status === 'ACTIVE' ? 'Disable' : 'Enable'}
              </Button>
              <Button variant="danger" leadingIcon={TrashIcon} onClick={() => setConfirm('delete')}>
                Delete
              </Button>
            </>
          }
        />
      </div>
      {s.status === 'DISABLED' && (
        <Flash variant="warning" className="mb-4">
          Disabled: its API keys are rejected.
        </Flash>
      )}
      <div className="mb-3 flex items-center justify-between">
        <h2 className="font-semibold">API keys</h2>
        <Button size="sm" variant="primary" leadingIcon={KeyIcon} onClick={() => setKeyOpen(true)}>
          Generate key
        </Button>
      </div>
      {keys.isPending ? (
        <SkeletonRows />
      ) : keys.error ? (
        <ErrorState error={keys.error} />
      ) : keys.data.items.length === 0 ? (
        <Box>
          <Blankslate compact icon={KeyIcon} title="No API keys" />
        </Box>
      ) : (
        <Box>
          {keys.data.items.map((k) => (
            <div key={k.id} className="box-row flex flex-wrap items-center gap-3">
              <KeyIcon size={16} className="text-muted" />
              <div className="min-w-0 flex-1">
                <p className="font-medium">
                  {k.name} <code className="ml-1 font-mono text-xs text-muted">{k.displayPrefix}…</code>
                </p>
                <p className="text-xs text-muted">
                  created <RelativeTime iso={k.createdAt} /> ·{' '}
                  {k.lastUsedAt ? (
                    <>
                      last used <RelativeTime iso={k.lastUsedAt} />
                    </>
                  ) : (
                    'never used'
                  )}{' '}
                  ·{' '}
                  {k.expiresAt ? (
                    <>
                      expires <RelativeTime iso={k.expiresAt} />
                    </>
                  ) : (
                    'no expiry'
                  )}
                </p>
              </div>
              <Label
                tone={k.status === 'ACTIVE' ? 'success' : k.status === 'ROTATING' ? 'warning' : 'neutral'}
              >
                {k.status.toLowerCase()}
              </Label>
              {k.status === 'ACTIVE' && (
                <>
                  <Button size="sm" onClick={() => setConfirm({ rotate: k })}>
                    Rotate
                  </Button>
                  <Button size="sm" variant="danger" onClick={() => setConfirm({ revoke: k })}>
                    Revoke
                  </Button>
                </>
              )}
            </div>
          ))}
        </Box>
      )}
      <Dialog
        open={keyOpen}
        onOpenChange={setKeyOpen}
        title="Generate API key"
        footer={
          <>
            <Button onClick={() => setKeyOpen(false)}>Cancel</Button>
            <Button
              variant="primary"
              disabled={!keyName.trim()}
              loading={create.isPending}
              onClick={() => create.mutate()}
            >
              Generate
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Name" required>
            <Input
              value={keyName}
              onChange={(e) => setKeyName(e.target.value)}
              placeholder="github-actions"
              autoFocus
            />
          </Field>
          <Field label="Expiration">
            <Select value={expires} onChange={(e) => setExpires(e.target.value)}>
              <option value="30">30 days</option>
              <option value="90">90 days</option>
              <option value="180">180 days</option>
              <option value="365">1 year</option>
            </Select>
          </Field>
          {create.error ? <ErrorState error={create.error} /> : null}
        </div>
      </Dialog>
      <SecretDialog
        open={!!secret}
        onClose={() => setSecret(null)}
        title="Your new API key"
        secret={secret}
        description={
          <>
            Use it as <code className="font-mono">Authorization: Bearer &lt;key&gt;</code>. It will not be
            shown again.
          </>
        }
      />
      <ConfirmDialog
        open={!!confirm && typeof confirm === 'object' && 'rotate' in confirm}
        onOpenChange={(o) => !o && setConfirm(null)}
        title="Rotate this key?"
        confirmLabel="Rotate"
        pending={rotate.isPending}
        error={rotate.error}
        onConfirm={() =>
          confirm && typeof confirm === 'object' && 'rotate' in confirm && rotate.mutate(confirm.rotate)
        }
      >
        A new key is issued; the old one keeps working for 24 hours so you can update your pipeline.
      </ConfirmDialog>
      <ConfirmDialog
        open={!!confirm && typeof confirm === 'object' && 'revoke' in confirm}
        onOpenChange={(o) => !o && setConfirm(null)}
        title="Revoke this key?"
        confirmLabel="Revoke now"
        danger
        pending={revoke.isPending}
        error={revoke.error}
        onConfirm={() =>
          confirm && typeof confirm === 'object' && 'revoke' in confirm && revoke.mutate(confirm.revoke)
        }
      >
        Requests with this key are rejected immediately.
      </ConfirmDialog>
      <ConfirmDialog
        open={confirm === 'delete'}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={`Delete ${s.name}?`}
        confirmLabel="Delete service account"
        danger
        confirmText={s.name}
        pending={del.isPending}
        error={del.error}
        onConfirm={() => del.mutate()}
      />
    </div>
  );
}

/* ----------------------------- Deployment policy --------------------------- */

export function DeploymentPolicyPage() {
  const ws = useWs();
  const { api } = useAuth();
  const qc = useQueryClient();
  const policy = useQuery({
    queryKey: ['deployment-policy', ws.o],
    queryFn: () => api.getDeploymentPolicy(ws.t, ws.o),
    retry: false,
  });
  const missing = isStatus(policy.error, 404);
  const [form, setForm] = useState<null | {
    productionApprovals: number;
    nonProductionApprovals: number;
    allowSelfApprovalNonProduction: boolean;
    allowWarningRules: boolean;
    deploymentsEnabled: boolean;
  }>(null);
  const current =
    form ??
    (policy.data
      ? { ...policy.data }
      : {
          productionApprovals: 1,
          nonProductionApprovals: 0,
          allowSelfApprovalNonProduction: false,
          allowWarningRules: false,
          deploymentsEnabled: true,
        });
  const canManage = ws.can('deployment_policy.manage');
  const save = useMutation({
    mutationFn: () => api.upsertDeploymentPolicy(ws.t, ws.o, { ...current, version: policy.data?.version }),
    onSuccess: () => {
      toast.success('Policy saved');
      setForm(null);
      void qc.invalidateQueries({ queryKey: ['deployment-policy', ws.o] });
    },
  });
  if (policy.isPending) return <PageSpinner />;
  if (policy.error && !missing) return <ErrorState error={policy.error} />;
  const set = (patch: Partial<typeof current>) => setForm({ ...current, ...patch });
  return (
    <div className="max-w-2xl">
      <PageHeader
        title="Deployment approval policy"
        description="How many people must approve a rule deployment before it runs. The database enforces these rules."
      />
      {missing && (
        <Flash variant="warning" className="mb-5">
          No policy yet — deployments are blocked until you save one.
        </Flash>
      )}
      <div className="space-y-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Production approvals" hint="At least 1">
            <Input
              type="number"
              min={1}
              max={10}
              value={current.productionApprovals}
              onChange={(e) => set({ productionApprovals: Number(e.target.value) })}
              disabled={!canManage}
            />
          </Field>
          <Field label="Staging / development approvals">
            <Input
              type="number"
              min={0}
              max={10}
              value={current.nonProductionApprovals}
              onChange={(e) => set({ nonProductionApprovals: Number(e.target.value) })}
              disabled={!canManage}
            />
          </Field>
        </div>
        <Checkbox
          label="Allow self-approval outside production"
          description="Requesters may approve their own non-production deployments."
          checked={current.allowSelfApprovalNonProduction}
          onChange={(e) => set({ allowSelfApprovalNonProduction: e.target.checked })}
          disabled={!canManage}
        />
        <Checkbox
          label="Allow rules with validation warnings"
          description="Invalid rules are never deployable."
          checked={current.allowWarningRules}
          onChange={(e) => set({ allowWarningRules: e.target.checked })}
          disabled={!canManage}
        />
        <Checkbox
          label="Deployments enabled"
          description="Turn off to freeze all deployments (e.g. during an incident)."
          checked={current.deploymentsEnabled}
          onChange={(e) => set({ deploymentsEnabled: e.target.checked })}
          disabled={!canManage}
        />
        {save.error ? <ErrorState error={save.error} /> : null}
        {canManage && (
          <Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>
            Save policy
          </Button>
        )}
        {policy.data && (
          <p className="text-xs text-muted">
            Version {policy.data.version} · updated <RelativeTime iso={policy.data.updatedAt} />
          </p>
        )}
      </div>
    </div>
  );
}

/* --------------------------------- Webhooks -------------------------------- */

const WEBHOOK_EVENTS = [
  ['deployment.requested', 'A deployment was requested'],
  ['deployment.approved', 'A deployment was approved'],
  ['deployment.rejected', 'A deployment was rejected'],
  ['deployment.succeeded', 'A deployment succeeded'],
  ['deployment.failed', 'A deployment failed'],
  ['connector.online', 'A connector came online'],
  ['connector.offline', 'A connector went offline'],
  ['conversion.completed', 'A conversion finished'],
] as const;

function WebhookForm({
  value,
  onChange,
}: {
  value: { url: string; description: string; events: string[] };
  onChange: (v: { url: string; description: string; events: string[] }) => void;
}) {
  return (
    <div className="space-y-4">
      <Field label="Payload URL" required hint="HTTPS endpoint; private and metadata addresses are refused.">
        <Input
          type="url"
          value={value.url}
          onChange={(e) => onChange({ ...value, url: e.target.value })}
          placeholder="https://hooks.example.com/sep"
        />
      </Field>
      <Field label="Description">
        <Input
          value={value.description}
          onChange={(e) => onChange({ ...value, description: e.target.value })}
        />
      </Field>
      <fieldset className="space-y-2">
        <legend className="mb-1 text-sm font-semibold">Events</legend>
        {WEBHOOK_EVENTS.map(([key, label]) => (
          <Checkbox
            key={key}
            label={<code className="font-mono text-[13px]">{key}</code>}
            description={label}
            checked={value.events.includes(key)}
            onChange={(e) =>
              onChange({
                ...value,
                events: e.target.checked ? [...value.events, key] : value.events.filter((x) => x !== key),
              })
            }
          />
        ))}
      </fieldset>
    </div>
  );
}

export function WebhooksPage() {
  const ws = useWs();
  const { api } = useAuth();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({
    url: '',
    description: '',
    events: ['deployment.succeeded', 'deployment.failed'],
  });
  const [secret, setSecret] = useState<string | null>(null);
  const list = useCursorList(['webhooks', ws.o], (cursor) =>
    api.listWebhooks(ws.t, ws.o, { limit: 50, cursor }),
  );
  const create = useMutation({
    mutationFn: () =>
      api.createWebhook(ws.t, ws.o, {
        url: form.url.trim(),
        description: form.description.trim() || undefined,
        events: form.events,
      }),
    onSuccess: (w) => {
      setOpen(false);
      setSecret(w.secret ?? null);
      void qc.invalidateQueries({ queryKey: ['webhooks', ws.o] });
    },
  });
  return (
    <div>
      <PageHeader
        title="Webhooks"
        description="Signed HTTP notifications (HMAC-SHA256) for deployment, connector and conversion events."
        actions={
          ws.can('webhook.manage') && (
            <Button variant="primary" leadingIcon={PlusIcon} onClick={() => setOpen(true)}>
              Add webhook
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
          <Blankslate icon={WebhookIcon} title="No webhooks">
            Notify chat, ticketing or your SOAR when deployments change state.
          </Blankslate>
        </Box>
      ) : (
        <Box>
          {list.items.map((w: WebhookDto) => (
            <Link key={w.id} to={w.id} className="box-row flex flex-wrap items-center gap-3 hover:bg-subtle">
              {w.status === 'ACTIVE' && w.consecutiveFailures === 0 ? (
                <CheckCircleFillIcon size={16} className="text-success" />
              ) : (
                <XCircleFillIcon size={16} className="text-danger" />
              )}
              <div className="min-w-0 flex-1">
                <p className="truncate font-mono text-[13px]">{w.url}</p>
                <p className="text-xs text-muted">
                  {w.events.length} events{w.description ? ` · ${w.description}` : ''}
                </p>
              </div>
              {w.status === 'DISABLED' && (
                <Label tone="warning">Disabled{w.disabledReason ? `: ${w.disabledReason}` : ''}</Label>
              )}
            </Link>
          ))}
        </Box>
      )}
      <LoadMore {...list.loadMore} />
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="Add webhook"
        footer={
          <>
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              variant="primary"
              disabled={!form.url.trim() || form.events.length === 0}
              loading={create.isPending}
              onClick={() => create.mutate()}
            >
              Add webhook
            </Button>
          </>
        }
      >
        <WebhookForm value={form} onChange={setForm} />
        {create.error ? <ErrorState error={create.error} className="mt-3" /> : null}
      </Dialog>
      <SecretDialog
        open={!!secret}
        onClose={() => setSecret(null)}
        title="Webhook signing secret"
        secret={secret}
        description="Verify the X-SEP-Signature header with this secret. It is not shown again."
      />
    </div>
  );
}

export function WebhookDetailPage() {
  const ws: WorkspaceContext = useWs();
  const { webhookId = '' } = useParams();
  const { api } = useAuth();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [form, setForm] = useState<null | { url: string; description: string; events: string[] }>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<null | 'delete' | 'rotate'>(null);
  const canManage = ws.can('webhook.manage');
  const hook = useQuery({
    queryKey: ['webhook', webhookId],
    queryFn: () => api.getWebhook(ws.t, ws.o, webhookId),
  });
  const deliveries = useCursorList(['webhook-deliveries', webhookId], (cursor) =>
    api.listWebhookDeliveries(ws.t, ws.o, webhookId, { limit: 30, cursor }),
  );
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['webhook', webhookId] });
    void qc.invalidateQueries({ queryKey: ['webhooks', ws.o] });
    void qc.invalidateQueries({ queryKey: ['webhook-deliveries', webhookId] });
  };
  const update = useMutation({
    mutationFn: (body: {
      url?: string;
      description?: string;
      events?: string[];
      status?: 'ACTIVE' | 'DISABLED';
    }) => api.updateWebhook(ws.t, ws.o, webhookId, { version: hook.data!.version, ...body }),
    onSuccess: () => {
      setForm(null);
      refresh();
    },
  });
  const ping = useMutation({
    mutationFn: () => api.pingWebhook(ws.t, ws.o, webhookId),
    onSuccess: () => {
      toast.success('Ping queued');
      setTimeout(refresh, 1500);
    },
  });
  const rotate = useMutation({
    mutationFn: () => api.rotateWebhookSecret(ws.t, ws.o, webhookId),
    onSuccess: (r) => {
      setConfirm(null);
      setSecret(r.secret);
    },
  });
  const del = useMutation({
    mutationFn: () => api.deleteWebhook(ws.t, ws.o, webhookId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['webhooks', ws.o] });
      navigate('..', { relative: 'path' });
    },
  });
  if (hook.isPending) return <PageSpinner />;
  if (hook.error) return <ErrorState error={hook.error} />;
  const w = hook.data;
  return (
    <div>
      <Breadcrumbs
        items={[{ label: 'Webhooks', to: `/${ws.organization.slug}/settings/webhooks` }, { label: w.url }]}
      />
      <div className="mt-4">
        <PageHeader
          title={<span className="break-all font-mono text-lg">{w.url}</span>}
          actions={
            canManage && (
              <>
                <Button loading={ping.isPending} onClick={() => ping.mutate()}>
                  Send ping
                </Button>
                <Button onClick={() => setConfirm('rotate')}>Rotate secret</Button>
                <Button
                  onClick={() => update.mutate({ status: w.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE' })}
                >
                  {w.status === 'ACTIVE' ? 'Disable' : 'Enable'}
                </Button>
                <Button variant="danger" leadingIcon={TrashIcon} onClick={() => setConfirm('delete')}>
                  Delete
                </Button>
              </>
            )
          }
        />
      </div>
      {w.status === 'DISABLED' && (
        <Flash variant="warning" className="mb-4">
          Disabled{w.disabledReason ? ` (${w.disabledReason})` : ''} after {w.consecutiveFailures} consecutive
          failures.
        </Flash>
      )}
      {update.error || ping.error ? <ErrorState error={update.error ?? ping.error} className="mb-4" /> : null}
      <Box
        header={
          <div className="flex flex-1 items-center justify-between">
            <span className="font-semibold">Settings</span>
            {canManage && !form && (
              <Button
                size="sm"
                onClick={() => setForm({ url: w.url, description: w.description ?? '', events: w.events })}
              >
                Edit
              </Button>
            )}
          </div>
        }
      >
        <div className="p-4">
          {form ? (
            <div className="space-y-4">
              <WebhookForm value={form} onChange={setForm} />
              <div className="flex justify-end gap-2">
                <Button onClick={() => setForm(null)}>Cancel</Button>
                <Button
                  variant="primary"
                  loading={update.isPending}
                  onClick={() =>
                    update.mutate({
                      url: form.url.trim(),
                      description: form.description.trim(),
                      events: form.events,
                    })
                  }
                >
                  Save
                </Button>
              </div>
            </div>
          ) : (
            <KeyValue
              items={[
                {
                  label: 'Events',
                  value: (
                    <div className="flex flex-wrap gap-1">
                      {w.events.map((e) => (
                        <Label key={e}>{e}</Label>
                      ))}
                    </div>
                  ),
                },
                { label: 'Description', value: w.description ?? '—' },
                { label: 'Created', value: <RelativeTime iso={w.createdAt} /> },
              ]}
            />
          )}
        </div>
      </Box>
      <h2 className="mb-2 mt-6 font-semibold">Recent deliveries</h2>
      {deliveries.isPending ? (
        <SkeletonRows />
      ) : deliveries.items.length === 0 ? (
        <Box>
          <Blankslate compact title="No deliveries yet">
            Send a ping to test the endpoint.
          </Blankslate>
        </Box>
      ) : (
        <Box>
          {deliveries.items.map((d) => (
            <div key={d.id} className="box-row flex flex-wrap items-center gap-3 text-sm">
              {d.deliveredAt ? (
                <CheckCircleFillIcon size={16} className="text-success" />
              ) : (
                <XCircleFillIcon size={16} className="text-danger" />
              )}
              <code className="font-mono text-xs">{d.eventType}</code>
              <span className="text-muted">
                {d.responseStatus ? `HTTP ${d.responseStatus}` : (d.errorCode ?? d.status.toLowerCase())}
              </span>
              <span className="text-xs text-muted">
                {d.attempts} attempt{d.attempts === 1 ? '' : 's'}
              </span>
              <span className="ml-auto text-xs text-muted">
                <RelativeTime iso={d.lastAttemptAt ?? d.createdAt} />
              </span>
            </div>
          ))}
        </Box>
      )}
      <LoadMore {...deliveries.loadMore} />
      <SecretDialog
        open={!!secret}
        onClose={() => setSecret(null)}
        title="New signing secret"
        secret={secret}
      />
      <ConfirmDialog
        open={confirm === 'rotate'}
        onOpenChange={(o) => !o && setConfirm(null)}
        title="Rotate the signing secret?"
        confirmLabel="Rotate"
        pending={rotate.isPending}
        error={rotate.error}
        onConfirm={() => rotate.mutate()}
      >
        Update your receiver right away; deliveries are signed with the new secret from now on.
      </ConfirmDialog>
      <ConfirmDialog
        open={confirm === 'delete'}
        onOpenChange={(o) => !o && setConfirm(null)}
        title="Delete this webhook?"
        confirmLabel="Delete"
        danger
        pending={del.isPending}
        error={del.error}
        onConfirm={() => del.mutate()}
      />
      <p className="mt-6 text-xs text-muted">
        <ButtonLink to="../.." relative="path" size="sm" variant="invisible">
          Back to settings
        </ButtonLink>
      </p>
    </div>
  );
}
