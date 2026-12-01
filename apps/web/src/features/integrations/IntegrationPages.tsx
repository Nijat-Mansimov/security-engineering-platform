import {
  CheckCircleFillIcon,
  HeartIcon,
  KeyIcon,
  PlugIcon,
  PlusIcon,
  ServerIcon,
  TrashIcon,
  XCircleFillIcon,
} from '@primer/octicons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { Button, ButtonLink } from '@/components/ui/Button';
import { Box, KeyValue, Label, RelativeTime, type Tone } from '@/components/ui/Display';
import { Blankslate, ErrorState, Flash, PageSpinner, SkeletonRows } from '@/components/ui/Feedback';
import { Field, Input, Select, Textarea } from '@/components/ui/Form';
import { Breadcrumbs, LoadMore, PageHeader } from '@/components/ui/Navigation';
import { ConfirmDialog, Dialog } from '@/components/ui/Overlay';
import type { IntegrationDto, IntegrationProviderDto, ProviderConfigSchema } from '@/lib/api/types';
import { useAuth } from '@/lib/auth/AuthProvider';
import {
  buildDefaultConfig,
  extractSchemaFields,
  toConfigObject,
  validateSchemaConfig,
} from '@/lib/schema-form';
import { useCursorList } from '@/lib/useCursorList';
import { useWs } from '@/lib/workspace';

export function HealthLabel({ health }: { health: string }) {
  const h = health.toUpperCase();
  const tone: Tone =
    h === 'HEALTHY' || h === 'ONLINE'
      ? 'success'
      : h === 'UNHEALTHY' || h === 'OFFLINE'
        ? 'danger'
        : h === 'DEGRADED'
          ? 'warning'
          : 'neutral';
  return <Label tone={tone}>{h.charAt(0) + h.slice(1).toLowerCase()}</Label>;
}

const envTone: Record<string, Tone> = { PRODUCTION: 'danger', STAGING: 'warning', DEVELOPMENT: 'info' };
export const EnvLabel = ({ env }: { env: string }) => (
  <Label tone={envTone[env] ?? 'neutral'}>{env.toLowerCase()}</Label>
);

function useProviders() {
  const { api } = useAuth();
  return useQuery({ queryKey: ['providers'], queryFn: () => api.listProviders(), staleTime: Infinity });
}

function SchemaFields({
  schema,
  values,
  errors,
  onChange,
}: {
  schema: ProviderConfigSchema | undefined;
  values: Record<string, string>;
  errors: Record<string, string>;
  onChange: (v: Record<string, string>) => void;
}) {
  return (
    <div className="space-y-4">
      {extractSchemaFields(schema).map((f) => (
        <Field
          key={f.key}
          label={f.label}
          required={f.required}
          hint={f.description}
          error={errors[f.key] ?? null}
        >
          {f.type === 'enum' ? (
            <Select
              value={values[f.key] ?? ''}
              onChange={(e) => onChange({ ...values, [f.key]: e.target.value })}
            >
              {!f.required && <option value="">—</option>}
              {f.enumValues!.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </Select>
          ) : f.type === 'boolean' ? (
            <Select
              value={values[f.key] ?? ''}
              onChange={(e) => onChange({ ...values, [f.key]: e.target.value })}
            >
              <option value="">Default</option>
              <option value="true">Yes</option>
              <option value="false">No</option>
            </Select>
          ) : f.type === 'textarea' ? (
            <Textarea
              value={values[f.key] ?? ''}
              onChange={(e) => onChange({ ...values, [f.key]: e.target.value })}
              className="font-mono text-xs"
              rows={5}
            />
          ) : (
            <Input
              type={f.type === 'number' ? 'number' : f.format === 'uri' ? 'url' : 'text'}
              value={values[f.key] ?? ''}
              onChange={(e) => onChange({ ...values, [f.key]: e.target.value })}
              placeholder={f.format === 'uri' ? 'https://' : undefined}
            />
          )}
        </Field>
      ))}
    </div>
  );
}

export function IntegrationsPage() {
  const ws = useWs();
  const { api } = useAuth();
  const providers = useProviders();
  const list = useCursorList(['integrations', ws.o], (cursor) =>
    api.listIntegrations(ws.t, ws.o, { limit: 50, cursor }),
  );
  const canManage = ws.can('integration.manage');
  const providerName = (key: string) => providers.data?.items.find((p) => p.key === key)?.name ?? key;
  return (
    <div className="container-app py-6">
      <PageHeader
        title="Integrations"
        description="SIEM and XDR platforms your rules are deployed to."
        actions={
          canManage && (
            <ButtonLink to="new" variant="primary" leadingIcon={PlusIcon}>
              New integration
            </ButtonLink>
          )
        }
      />
      {list.isPending ? (
        <SkeletonRows />
      ) : list.error ? (
        <ErrorState error={list.error} />
      ) : list.items.length === 0 ? (
        <Box>
          <Blankslate
            icon={PlugIcon}
            title="No integrations yet"
            action={
              canManage && (
                <ButtonLink to="new" variant="primary">
                  Connect a SIEM
                </ButtonLink>
              )
            }
          >
            Connect Splunk or Cortex XSIAM directly or through a connector agent in your network.
          </Blankslate>
        </Box>
      ) : (
        <Box>
          {list.items.map((i) => (
            <Link
              key={i.id}
              to={i.id}
              className="box-row flex flex-wrap items-center gap-3 hover:bg-subtle/60"
            >
              <PlugIcon size={20} className="text-brand-fg" />
              <div className="min-w-0 flex-1">
                <p className="font-semibold">{i.name}</p>
                <p className="text-xs text-muted">
                  {providerName(i.provider)} ·{' '}
                  {i.executionMode === 'CONNECTOR' ? 'via connector agent' : 'direct'}
                  {i.healthCheckedAt ? (
                    <>
                      {' '}
                      · checked <RelativeTime iso={i.healthCheckedAt} />
                    </>
                  ) : (
                    ''
                  )}
                </p>
              </div>
              <EnvLabel env={i.environment} />
              {i.status === 'DISABLED' && <Label>Disabled</Label>}
              {!i.credential && i.executionMode === 'DIRECT' && (
                <Label tone="warning" icon={KeyIcon}>
                  No credential
                </Label>
              )}
              <HealthLabel health={i.health} />
            </Link>
          ))}
        </Box>
      )}
      <LoadMore {...list.loadMore} />
    </div>
  );
}

export function NewIntegrationPage() {
  const ws = useWs();
  const { api } = useAuth();
  const navigate = useNavigate();
  const providers = useProviders();
  const connectors = useQuery({
    queryKey: ['connectors', ws.o, 'pick'],
    queryFn: () => api.listConnectors(ws.t, ws.o, { limit: 100 }),
  });
  const [providerKey, setProviderKey] = useState('');
  const provider: IntegrationProviderDto | undefined =
    providers.data?.items.find((p) => p.key === providerKey) ?? providers.data?.items[0];
  const [name, setName] = useState('');
  const [environment, setEnvironment] = useState<'PRODUCTION' | 'STAGING' | 'DEVELOPMENT'>('PRODUCTION');
  const [mode, setMode] = useState<'DIRECT' | 'CONNECTOR'>('DIRECT');
  const [connectorId, setConnectorId] = useState('');
  const [values, setValues] = useState<Record<string, string> | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const config = values ?? buildDefaultConfig(provider?.configSchema);
  const create = useMutation({
    mutationFn: () =>
      api.createIntegration(ws.t, ws.o, {
        name: name.trim(),
        provider: provider!.key,
        environment,
        executionMode: mode,
        connectorId: mode === 'CONNECTOR' ? connectorId || undefined : undefined,
        config: toConfigObject(provider?.configSchema, config),
      }),
    onSuccess: (i) => {
      toast.success('Integration created');
      navigate(`../${i.id}`, { relative: 'path' });
    },
  });
  const submit = () => {
    const errs = validateSchemaConfig(provider?.configSchema, config);
    setErrors(errs);
    if (Object.keys(errs).length === 0) create.mutate();
  };
  if (providers.isPending) return <PageSpinner />;
  return (
    <div className="container-narrow max-w-[760px] py-6">
      <PageHeader
        title="New integration"
        description="Credentials are added after creation and are write-only."
      />
      <div className="space-y-6">
        <div className="grid gap-3 sm:grid-cols-2">
          {(providers.data?.items ?? []).map((p) => (
            <button
              key={p.key}
              type="button"
              onClick={() => {
                setProviderKey(p.key);
                setValues(null);
              }}
              className={`box p-4 text-left ${provider?.key === p.key ? 'border-brand ring-2 ring-brand/25' : 'hover:border-faint'}`}
            >
              <p className="font-semibold">{p.name}</p>
              <p className="text-xs text-muted">
                {p.dialects.join(', ')} · {p.executionModes.join(' / ').toLowerCase()}
              </p>
            </button>
          ))}
        </div>
        {provider?.notes.length ? (
          <Flash variant="info">
            {provider.notes.map((n) => (
              <p key={n}>{n}</p>
            ))}
          </Flash>
        ) : null}
        <Field label="Name" required>
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Splunk production" />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Environment" hint="Production deployments need more approvals">
            <Select
              value={environment}
              onChange={(e) => setEnvironment(e.target.value as typeof environment)}
            >
              <option value="PRODUCTION">Production</option>
              <option value="STAGING">Staging</option>
              <option value="DEVELOPMENT">Development</option>
            </Select>
          </Field>
          <Field label="Execution">
            <Select value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
              {(provider?.executionModes ?? ['DIRECT']).map((m) => (
                <option key={m} value={m}>
                  {m === 'DIRECT'
                    ? 'Direct (platform calls the SIEM)'
                    : 'Connector agent (inside your network)'}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        {mode === 'CONNECTOR' && (
          <Field label="Connector" hint="The agent holds the SIEM credential locally.">
            <Select value={connectorId} onChange={(e) => setConnectorId(e.target.value)}>
              <option value="">Select a connector…</option>
              {(connectors.data?.items ?? []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <section className="border-t border-default pt-5">
          <h2 className="mb-3 font-semibold">{provider?.name} configuration</h2>
          <SchemaFields
            schema={provider?.configSchema}
            values={config}
            errors={errors}
            onChange={setValues}
          />
        </section>
        {create.error ? <ErrorState error={create.error} /> : null}
        <div className="flex justify-end">
          <Button
            variant="primary"
            disabled={!name.trim() || !provider || (mode === 'CONNECTOR' && !connectorId)}
            loading={create.isPending}
            onClick={submit}
          >
            Create integration
          </Button>
        </div>
      </div>
    </div>
  );
}

export function IntegrationDetailPage() {
  const ws = useWs();
  const { integrationId = '' } = useParams();
  const { api } = useAuth();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const providers = useProviders();
  const [credOpen, setCredOpen] = useState(false);
  const [credKind, setCredKind] = useState('');
  const [secret, setSecret] = useState('');
  const [edit, setEdit] = useState<{ name: string; values: Record<string, string> } | null>(null);
  const [confirm, setConfirm] = useState<null | 'delete' | 'credential'>(null);
  const canManage = ws.can('integration.manage');
  const integ = useQuery({
    queryKey: ['integration', integrationId],
    queryFn: () => api.getIntegration(ws.t, ws.o, integrationId),
  });
  const events = useCursorList(['integration-events', integrationId], (cursor) =>
    api.listIntegrationEvents(ws.t, ws.o, integrationId, { limit: 30, cursor }),
  );
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['integration', integrationId] });
    void qc.invalidateQueries({ queryKey: ['integrations', ws.o] });
    void qc.invalidateQueries({ queryKey: ['integration-events', integrationId] });
  };
  const provider = providers.data?.items.find((p) => p.key === integ.data?.provider);
  const setCredential = useMutation({
    mutationFn: () =>
      api.setIntegrationCredential(ws.t, ws.o, integrationId, {
        kind: credKind || provider!.credentialKinds[0]!.kind,
        secret,
      }),
    onSuccess: () => {
      toast.success('Credential stored');
      setSecret('');
      setCredOpen(false);
      refresh();
    },
  });
  const removeCredential = useMutation({
    mutationFn: () => api.deleteIntegrationCredential(ws.t, ws.o, integrationId),
    onSuccess: () => {
      setConfirm(null);
      refresh();
    },
  });
  const check = useMutation({
    mutationFn: () => api.healthCheckIntegration(ws.t, ws.o, integrationId),
    onSuccess: (r) => {
      toast.success(r.queued ? 'Health check queued' : 'Health check finished');
      setTimeout(refresh, 1500);
    },
  });
  const update = useMutation({
    mutationFn: (body: { name?: string; config?: Record<string, unknown>; status?: 'ACTIVE' | 'DISABLED' }) =>
      api.updateIntegration(ws.t, ws.o, integrationId, { version: integ.data!.version, ...body }),
    onSuccess: () => {
      setEdit(null);
      refresh();
    },
  });
  const del = useMutation({
    mutationFn: () => api.deleteIntegration(ws.t, ws.o, integrationId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['integrations', ws.o] });
      navigate('..', { relative: 'path' });
    },
  });
  if (integ.isPending) return <PageSpinner />;
  if (integ.error)
    return (
      <div className="container-app py-6">
        <ErrorState error={integ.error} />
      </div>
    );
  const i: IntegrationDto = integ.data;
  return (
    <div className="container-app py-6">
      <Breadcrumbs
        items={[{ label: 'Integrations', to: `/${ws.organization.slug}/integrations` }, { label: i.name }]}
      />
      <div className="mt-4 flex flex-wrap items-center gap-3 border-b border-default pb-4">
        <PlugIcon size={24} className="text-brand-fg" />
        <h1 className="text-2xl font-semibold">{i.name}</h1>
        <EnvLabel env={i.environment} />
        <HealthLabel health={i.health} />
        {i.status === 'DISABLED' && <Label>Disabled</Label>}
        {canManage && (
          <div className="ml-auto flex flex-wrap gap-2">
            <Button leadingIcon={HeartIcon} loading={check.isPending} onClick={() => check.mutate()}>
              Run health check
            </Button>
            <Button
              loading={update.isPending && !!update.variables?.status}
              onClick={() => update.mutate({ status: i.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE' })}
            >
              {i.status === 'ACTIVE' ? 'Disable' : 'Enable'}
            </Button>
            <Button variant="danger" leadingIcon={TrashIcon} onClick={() => setConfirm('delete')}>
              Delete
            </Button>
          </div>
        )}
      </div>
      {check.error || update.error ? (
        <ErrorState error={check.error ?? update.error} className="mt-4" />
      ) : null}
      <div className="mt-6 grid gap-8 lg:grid-cols-[1fr_340px]">
        <div className="min-w-0 space-y-6">
          <Box
            header={
              <div className="flex flex-1 items-center justify-between">
                <span className="font-semibold">Configuration</span>
                {canManage && !edit && (
                  <Button
                    size="sm"
                    onClick={() =>
                      setEdit({
                        name: i.name,
                        values: Object.fromEntries(Object.entries(i.config).map(([k, v]) => [k, String(v)])),
                      })
                    }
                  >
                    Edit
                  </Button>
                )}
              </div>
            }
          >
            <div className="p-4">
              {edit ? (
                <div className="space-y-4">
                  <Field label="Name">
                    <Input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
                  </Field>
                  <SchemaFields
                    schema={provider?.configSchema}
                    values={edit.values}
                    errors={{}}
                    onChange={(v) => setEdit({ ...edit, values: v })}
                  />
                  <div className="flex justify-end gap-2">
                    <Button onClick={() => setEdit(null)}>Cancel</Button>
                    <Button
                      variant="primary"
                      loading={update.isPending}
                      onClick={() =>
                        update.mutate({
                          name: edit.name.trim(),
                          config: toConfigObject(provider?.configSchema, edit.values),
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
                    { label: 'Provider', value: provider?.name ?? i.provider },
                    {
                      label: 'Execution',
                      value:
                        i.executionMode === 'CONNECTOR' ? (
                          <>
                            Connector agent{' '}
                            {i.connectorId && (
                              <Link
                                to={`/${ws.organization.slug}/connectors/${i.connectorId}`}
                                className="link"
                              >
                                view
                              </Link>
                            )}
                          </>
                        ) : (
                          'Direct'
                        ),
                    },
                    ...Object.entries(i.config).map(([k, v]) => ({
                      label: k,
                      value: <code className="break-all font-mono text-xs">{String(v)}</code>,
                    })),
                    { label: 'Capabilities', value: i.capabilities.join(', ') || '—' },
                    { label: 'Updated', value: <RelativeTime iso={i.updatedAt} /> },
                  ]}
                />
              )}
            </div>
          </Box>
          <section>
            <h2 className="mb-2 font-semibold">Activity</h2>
            {events.isPending ? (
              <SkeletonRows />
            ) : events.items.length === 0 ? (
              <Box>
                <Blankslate compact title="No activity yet" />
              </Box>
            ) : (
              <Box>
                {events.items.map((e) => (
                  <div key={e.id} className="box-row flex items-center gap-3 text-sm">
                    {e.type.includes('fail') || e.type.includes('unhealthy') ? (
                      <XCircleFillIcon size={16} className="text-danger" />
                    ) : (
                      <CheckCircleFillIcon size={16} className="text-success" />
                    )}
                    <code className="font-mono text-xs">{e.type}</code>
                    <span className="min-w-0 flex-1 truncate text-muted">
                      {Object.entries(e.data)
                        .slice(0, 3)
                        .map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
                        .join(' · ')}
                    </span>
                    <span className="text-xs text-muted">
                      <RelativeTime iso={e.createdAt} />
                    </span>
                  </div>
                ))}
              </Box>
            )}
            <LoadMore {...events.loadMore} />
          </section>
        </div>
        <aside className="space-y-4">
          <Box
            header={
              <span className="flex items-center gap-2 font-semibold">
                <KeyIcon size={16} /> Credential
              </span>
            }
          >
            <div className="space-y-3 p-4 text-sm">
              {i.executionMode === 'CONNECTOR' ? (
                <p className="text-muted">
                  <ServerIcon size={14} /> The connector agent holds this credential inside your network. It
                  is never sent to the platform.
                </p>
              ) : i.credential ? (
                <>
                  <p>
                    Stored <code className="font-mono">{i.credential.kind}</code>, rotated{' '}
                    <RelativeTime iso={i.credential.rotatedAt} />.
                  </p>
                  <p className="text-xs text-muted">
                    Write-only: the value can be replaced but never displayed.
                  </p>
                </>
              ) : (
                <Flash variant="warning">No credential yet. Deployments fail until one is added.</Flash>
              )}
              {canManage && i.executionMode === 'DIRECT' && (
                <div className="flex gap-2">
                  <Button size="sm" variant="primary" onClick={() => setCredOpen(true)}>
                    {i.credential ? 'Replace' : 'Add credential'}
                  </Button>
                  {i.credential && (
                    <Button size="sm" variant="danger" onClick={() => setConfirm('credential')}>
                      Remove
                    </Button>
                  )}
                </div>
              )}
            </div>
          </Box>
          <Box header={<span className="font-semibold">Deployments</span>}>
            <div className="p-4 text-sm">
              <Link to={`/${ws.organization.slug}/deployments?integrationId=${i.id}`} className="link">
                View deployments to this integration
              </Link>
            </div>
          </Box>
        </aside>
      </div>
      <Dialog
        open={credOpen}
        onOpenChange={(o) => {
          setCredOpen(o);
          if (!o) setSecret('');
        }}
        title={i.credential ? 'Replace credential' : 'Add credential'}
        description="Encrypted on arrival (per-secret key, KMS-wrapped) and only decrypted by the worker for a single call."
        footer={
          <>
            <Button onClick={() => setCredOpen(false)}>Cancel</Button>
            <Button
              variant="primary"
              disabled={!secret}
              loading={setCredential.isPending}
              onClick={() => setCredential.mutate()}
            >
              Save credential
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Type">
            <Select
              value={credKind || provider?.credentialKinds[0]?.kind}
              onChange={(e) => setCredKind(e.target.value)}
            >
              {(provider?.credentialKinds ?? []).map((k) => (
                <option key={k.kind} value={k.kind}>
                  {k.description}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Secret" required>
            <Input
              type="password"
              autoComplete="off"
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
            />
          </Field>
          {setCredential.error ? <ErrorState error={setCredential.error} /> : null}
        </div>
      </Dialog>
      <ConfirmDialog
        open={confirm === 'credential'}
        onOpenChange={(o) => !o && setConfirm(null)}
        title="Remove the stored credential?"
        confirmLabel="Remove"
        danger
        pending={removeCredential.isPending}
        error={removeCredential.error}
        onConfirm={() => removeCredential.mutate()}
      />
      <ConfirmDialog
        open={confirm === 'delete'}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={`Delete ${i.name}?`}
        confirmLabel="Delete integration"
        danger
        confirmText={i.name}
        pending={del.isPending}
        error={del.error}
        onConfirm={() => del.mutate()}
      >
        Deployment history is kept; new deployments to it are no longer possible.
      </ConfirmDialog>
    </div>
  );
}
