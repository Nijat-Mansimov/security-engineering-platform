import {
  DatabaseIcon,
  OrganizationIcon,
  PackageIcon,
  SearchIcon,
  ServerIcon,
  TrashIcon,
} from '@primer/octicons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Navigate, Outlet } from 'react-router';
import { toast } from 'sonner';
import { AppFrame, RequireAuth } from '@/components/layout/Layouts';
import { AppHeader } from '@/components/layout/AppHeader';
import { Button } from '@/components/ui/Button';
import { Box, KeyValue, Label, RelativeTime } from '@/components/ui/Display';
import { Blankslate, ErrorState, Flash, PageSpinner, SkeletonRows } from '@/components/ui/Feedback';
import { Field, Input, Select } from '@/components/ui/Form';
import { PageHeader, SideNav } from '@/components/ui/Navigation';
import { ConfirmDialog, Dialog } from '@/components/ui/Overlay';
import { isApiError } from '@/lib/api/client';
import type { PlanDto, TenantDto } from '@/lib/api/types';
import { useAuth } from '@/lib/auth/AuthProvider';
import { formatDate, providerName } from '@/lib/format';
import { usePlatformAccess } from './access';

export { usePlatformAccess };

export function PlatformLayout() {
  const access = usePlatformAccess();
  return (
    <RequireAuth>
      <AppFrame
        header={
          <AppHeader
            context={
              <span className="inline-flex items-center gap-2">
                Operator console <Label tone="accent">platform</Label>
              </span>
            }
          />
        }
      >
        {access.isPending ? (
          <PageSpinner />
        ) : access.error ? (
          isApiError(access.error) && (access.error.status === 403 || access.error.status === 404) ? (
            <Navigate to="/dashboard" replace />
          ) : (
            <div className="container-app py-8">
              <ErrorState error={access.error} />
            </div>
          )
        ) : (
          <div className="container-app grid gap-8 py-6 md:grid-cols-[220px_1fr]">
            <SideNav
              label="Operator console"
              groups={[
                {
                  items: [
                    { to: '/_platform/plans', label: 'Plans', icon: PackageIcon },
                    { to: '/_platform/tenants', label: 'Workspaces', icon: OrganizationIcon },
                    { to: '/_platform/git-instances', label: 'Git instances', icon: ServerIcon },
                  ],
                },
              ]}
            />
            <div className="min-w-0">
              <Outlet />
            </div>
          </div>
        )}
      </AppFrame>
    </RequireAuth>
  );
}

export function PlatformPlansPage() {
  const { api } = useAuth();
  const qc = useQueryClient();
  const [editing, setEditing] = useState<{ plan: PlanDto; values: Record<string, string> } | null>(null);
  const plans = useQuery({ queryKey: ['platform-plans'], queryFn: () => api.listPlatformPlans() });
  const save = useMutation({
    mutationFn: () =>
      api.setPlatformPlanEntitlements(
        editing!.plan.key,
        Object.fromEntries(Object.entries(editing!.values).map(([k, v]) => [k, Number(v)])),
      ),
    onSuccess: () => {
      toast.success('Entitlements updated');
      setEditing(null);
      void qc.invalidateQueries({ queryKey: ['platform-plans'] });
      void qc.invalidateQueries({ queryKey: ['plans'] });
    },
  });
  return (
    <div>
      <PageHeader
        title="Plans"
        description="Plan entitlements are data: changes apply to every workspace on the plan. -1 means unlimited, 0 disables a feature."
      />
      {plans.isPending ? (
        <SkeletonRows />
      ) : plans.error ? (
        <ErrorState error={plans.error} />
      ) : (
        <div className="grid gap-4 lg:grid-cols-3">
          {plans.data.items.map((p) => (
            <Box
              key={p.key}
              header={
                <div className="flex flex-1 items-center justify-between">
                  <span className="font-semibold">{p.name}</span>
                  <Button
                    size="sm"
                    onClick={() =>
                      setEditing({
                        plan: p,
                        values: Object.fromEntries(
                          Object.entries(p.entitlements).map(([k, v]) => [k, String(v)]),
                        ),
                      })
                    }
                  >
                    Edit
                  </Button>
                </div>
              }
            >
              <dl className="divide-y divide-muted-border text-sm">
                {Object.entries(p.entitlements).map(([k, v]) => (
                  <div key={k} className="flex justify-between px-4 py-1.5">
                    <dt className="font-mono text-xs text-muted">{k}</dt>
                    <dd className="font-mono text-xs">{v}</dd>
                  </div>
                ))}
              </dl>
            </Box>
          ))}
        </div>
      )}
      <Dialog
        open={!!editing}
        onOpenChange={(o) => !o && setEditing(null)}
        title={`Edit ${editing?.plan.name} entitlements`}
        size="lg"
        footer={
          <>
            <Button onClick={() => setEditing(null)}>Cancel</Button>
            <Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>
              Save
            </Button>
          </>
        }
      >
        {editing && (
          <div className="grid gap-3 sm:grid-cols-2">
            {Object.entries(editing.values).map(([k, v]) => (
              <Field key={k} label={<code className="font-mono text-xs">{k}</code>}>
                <Input
                  type="number"
                  min={-1}
                  value={v}
                  onChange={(e) =>
                    setEditing({ ...editing, values: { ...editing.values, [k]: e.target.value } })
                  }
                />
              </Field>
            ))}
            {save.error ? <ErrorState error={save.error} className="sm:col-span-2" /> : null}
          </div>
        )}
      </Dialog>
    </div>
  );
}

export function PlatformTenantsPage() {
  const { api } = useAuth();
  const qc = useQueryClient();
  const [slug, setSlug] = useState('');
  const [tenant, setTenant] = useState<TenantDto | null>(null);
  const [planKey, setPlanKey] = useState('team');
  const [override, setOverride] = useState({ key: '', value: '', reason: '' });
  const [removing, setRemoving] = useState<string | null>(null);
  const [instance, setInstance] = useState('');
  const lookup = useMutation({
    mutationFn: () => api.lookupPlatformTenant(slug.trim()),
    onSuccess: setTenant,
  });
  const sub = useQuery({
    queryKey: ['platform-sub', tenant?.id],
    queryFn: () => api.getPlatformTenantSubscription(tenant!.id),
    enabled: !!tenant,
  });
  const plans = useQuery({ queryKey: ['platform-plans'], queryFn: () => api.listPlatformPlans() });
  const instances = useQuery({ queryKey: ['platform-git'], queryFn: () => api.listPlatformGitInstances() });
  const refresh = () => void qc.invalidateQueries({ queryKey: ['platform-sub', tenant?.id] });
  const setPlan = useMutation({
    mutationFn: () => api.setPlatformTenantSubscription(tenant!.id, { planKey, status: 'ACTIVE' }),
    onSuccess: () => {
      toast.success('Subscription set');
      refresh();
    },
  });
  const addOverride = useMutation({
    mutationFn: () =>
      api.setPlatformOverride(tenant!.id, override.key, {
        value: Number(override.value),
        reason: override.reason.trim(),
      }),
    onSuccess: () => {
      setOverride({ key: '', value: '', reason: '' });
      refresh();
    },
  });
  const delOverride = useMutation({
    mutationFn: (k: string) => api.deletePlatformOverride(tenant!.id, k),
    onSuccess: () => {
      setRemoving(null);
      refresh();
    },
  });
  const assign = useMutation({
    mutationFn: () => api.assignPlatformTenantGitInstance(tenant!.id, instance),
    onSuccess: () => toast.success('Git instance assigned'),
  });
  return (
    <div className="space-y-6">
      <PageHeader
        title="Workspaces"
        description="Look up a workspace by its slug to manage its subscription and limits. All operator actions are audited in the workspace."
      />
      <form
        onSubmit={(e) => {
          e.preventDefault();
          lookup.mutate();
        }}
        className="flex max-w-md gap-2"
      >
        <Input
          value={slug}
          onChange={(e) => setSlug(e.target.value)}
          placeholder="workspace-slug"
          className="font-mono"
          aria-label="Workspace slug"
        />
        <Button type="submit" leadingIcon={SearchIcon} loading={lookup.isPending} disabled={!slug.trim()}>
          Look up
        </Button>
      </form>
      {lookup.error ? <ErrorState error={lookup.error} /> : null}
      {tenant && (
        <>
          <Box header={<span className="font-semibold">{tenant.name}</span>}>
            <div className="p-4">
              <KeyValue
                items={[
                  { label: 'Slug', value: tenant.slug },
                  { label: 'Kind', value: tenant.kind.toLowerCase() },
                  { label: 'Status', value: tenant.status.toLowerCase() },
                  { label: 'Created', value: <RelativeTime iso={tenant.createdAt} /> },
                  { label: 'ID', value: <code className="font-mono text-xs">{tenant.id}</code> },
                ]}
              />
            </div>
          </Box>
          {sub.data && (
            <Box header={<span className="font-semibold">Subscription</span>}>
              <div className="space-y-4 p-4">
                <p className="text-sm">
                  <strong>{sub.data.effectivePlan.name}</strong> ·{' '}
                  {sub.data.subscription.status.toLowerCase()} · until{' '}
                  {formatDate(sub.data.subscription.currentPeriodEnd)} · provider{' '}
                  {providerName(sub.data.provider)}
                </p>
                <div className="flex flex-wrap items-end gap-2">
                  <Field label="Set plan">
                    <Select value={planKey} onChange={(e) => setPlanKey(e.target.value)}>
                      {(plans.data?.items ?? []).map((p) => (
                        <option key={p.key} value={p.key}>
                          {p.name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Button loading={setPlan.isPending} onClick={() => setPlan.mutate()}>
                    Apply
                  </Button>
                </div>
                {setPlan.error ? <ErrorState error={setPlan.error} /> : null}
              </div>
            </Box>
          )}
          {sub.data && (
            <Box header={<span className="font-semibold">Entitlement overrides</span>}>
              <div className="space-y-3 p-4">
                {Object.entries(sub.data.overrides).length === 0 ? (
                  <p className="text-sm text-muted">None.</p>
                ) : (
                  <ul className="space-y-1 text-sm">
                    {Object.entries(sub.data.overrides).map(([k, v]) => (
                      <li key={k} className="flex items-center gap-2">
                        <code className="font-mono text-xs">{k}</code> = {v.value}{' '}
                        <span className="text-muted">({v.reason})</span>
                        <Button
                          size="sm"
                          variant="invisible"
                          leadingIcon={TrashIcon}
                          aria-label={`Remove ${k}`}
                          onClick={() => setRemoving(k)}
                        />
                      </li>
                    ))}
                  </ul>
                )}
                <div className="grid gap-2 sm:grid-cols-[1fr_120px_1fr_auto] sm:items-end">
                  <Field label="Feature">
                    <Select
                      value={override.key}
                      onChange={(e) => setOverride({ ...override, key: e.target.value })}
                    >
                      <option value="">Select…</option>
                      {Object.keys(sub.data.entitlements).map((k) => (
                        <option key={k} value={k}>
                          {k}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="Value">
                    <Input
                      type="number"
                      value={override.value}
                      onChange={(e) => setOverride({ ...override, value: e.target.value })}
                    />
                  </Field>
                  <Field label="Reason">
                    <Input
                      value={override.reason}
                      onChange={(e) => setOverride({ ...override, reason: e.target.value })}
                      placeholder="contract #123"
                    />
                  </Field>
                  <Button
                    disabled={!override.key || override.value === '' || !override.reason.trim()}
                    loading={addOverride.isPending}
                    onClick={() => addOverride.mutate()}
                  >
                    Add
                  </Button>
                </div>
                {addOverride.error ? <ErrorState error={addOverride.error} /> : null}
              </div>
            </Box>
          )}
          <Box header={<span className="font-semibold">Dedicated Git instance</span>}>
            <div className="flex flex-wrap items-end gap-2 p-4">
              <Field label="Instance">
                <Select value={instance} onChange={(e) => setInstance(e.target.value)}>
                  <option value="">Select…</option>
                  {(instances.data?.items ?? []).map((i) => (
                    <option key={i.name} value={i.name}>
                      {i.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Button disabled={!instance} loading={assign.isPending} onClick={() => assign.mutate()}>
                Assign
              </Button>
              {assign.error ? (
                <ErrorState error={assign.error} className="w-full" />
              ) : (
                <p className="w-full text-xs text-muted">
                  Only for entitled workspaces that have no Git data yet.
                </p>
              )}
            </div>
          </Box>
        </>
      )}
      <ConfirmDialog
        open={!!removing}
        onOpenChange={(o) => !o && setRemoving(null)}
        title={`Remove override ${removing}?`}
        confirmLabel="Remove"
        pending={delOverride.isPending}
        error={delOverride.error}
        onConfirm={() => removing && delOverride.mutate(removing)}
      />
    </div>
  );
}

export function PlatformGitInstancesPage() {
  const { api } = useAuth();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({
    name: '',
    baseUrl: '',
    sshHost: '',
    sshPort: '',
    adminUsername: '',
    adminToken: '',
  });
  const list = useQuery({ queryKey: ['platform-git'], queryFn: () => api.listPlatformGitInstances() });
  const register = useMutation({
    mutationFn: () =>
      api.registerPlatformGitInstance({
        name: form.name.trim(),
        baseUrl: form.baseUrl.trim(),
        sshHost: form.sshHost.trim() || undefined,
        sshPort: form.sshPort ? Number(form.sshPort) : undefined,
        adminUsername: form.adminUsername.trim(),
        adminToken: form.adminToken,
      }),
    onSuccess: () => {
      toast.success('Instance registered and verified');
      setOpen(false);
      setForm({ name: '', baseUrl: '', sshHost: '', sshPort: '', adminUsername: '', adminToken: '' });
      void qc.invalidateQueries({ queryKey: ['platform-git'] });
    },
  });
  return (
    <div>
      <PageHeader
        title="Dedicated Git instances"
        description="Forgejo instances for enterprise workspaces. Credentials are verified, envelope-encrypted and never shown again."
        actions={
          <Button variant="primary" onClick={() => setOpen(true)}>
            Register instance
          </Button>
        }
      />
      {list.isPending ? (
        <SkeletonRows />
      ) : list.error ? (
        <ErrorState error={list.error} />
      ) : list.data.items.length === 0 ? (
        <Box>
          <Blankslate icon={DatabaseIcon} title="No dedicated instances">
            All workspaces use the shared Git instance.
          </Blankslate>
        </Box>
      ) : (
        <Box>
          {list.data.items.map((i) => (
            <div key={i.name} className="box-row flex flex-wrap items-center gap-3">
              <ServerIcon size={16} className="text-muted" />
              <div className="min-w-0 flex-1">
                <p className="font-semibold">{i.name}</p>
                <p className="font-mono text-xs text-muted">
                  {i.baseUrl}
                  {i.sshHost ? ` · ssh ${i.sshHost}:${i.sshPort ?? 22}` : ''}
                </p>
              </div>
              {i.createdAt && (
                <span className="text-xs text-muted">
                  <RelativeTime iso={i.createdAt} />
                </span>
              )}
            </div>
          ))}
        </Box>
      )}
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="Register a Git instance"
        footer={
          <>
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              variant="primary"
              disabled={!form.name || !form.baseUrl || !form.adminUsername || !form.adminToken}
              loading={register.isPending}
              onClick={() => register.mutate()}
            >
              Verify & register
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Name" required>
            <Input
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="acme-forgejo"
            />
          </Field>
          <Field label="Base URL" required>
            <Input
              type="url"
              value={form.baseUrl}
              onChange={(e) => setForm({ ...form, baseUrl: e.target.value })}
              placeholder="https://git.acme.internal"
            />
          </Field>
          <div className="grid gap-4 sm:grid-cols-[1fr_120px]">
            <Field label="SSH host">
              <Input value={form.sshHost} onChange={(e) => setForm({ ...form, sshHost: e.target.value })} />
            </Field>
            <Field label="SSH port">
              <Input
                type="number"
                value={form.sshPort}
                onChange={(e) => setForm({ ...form, sshPort: e.target.value })}
              />
            </Field>
          </div>
          <Field label="Admin username" required>
            <Input
              value={form.adminUsername}
              onChange={(e) => setForm({ ...form, adminUsername: e.target.value })}
            />
          </Field>
          <Field label="Admin token" required>
            <Input
              type="password"
              autoComplete="off"
              value={form.adminToken}
              onChange={(e) => setForm({ ...form, adminToken: e.target.value })}
            />
          </Field>
          <Flash variant="info">
            The platform connects to the instance to verify the credential before storing it.
          </Flash>
          {register.error ? <ErrorState error={register.error} /> : null}
        </div>
      </Dialog>
    </div>
  );
}
