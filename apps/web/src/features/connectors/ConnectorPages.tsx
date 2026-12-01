import { KeyIcon, PlusIcon, ServerIcon, TrashIcon } from '@primer/octicons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { Button } from '@/components/ui/Button';
import { Box, CodeBlock, KeyValue, Label, RelativeTime } from '@/components/ui/Display';
import { Blankslate, ErrorState, Flash, PageSpinner, SkeletonRows } from '@/components/ui/Feedback';
import { Field, Input, Textarea } from '@/components/ui/Form';
import { Breadcrumbs, LoadMore, PageHeader } from '@/components/ui/Navigation';
import { ConfirmDialog, Dialog, SecretDialog } from '@/components/ui/Overlay';
import type { EnrollmentTokenResponseDto } from '@/lib/api/types';
import { useAuth } from '@/lib/auth/AuthProvider';
import { useCursorList } from '@/lib/useCursorList';
import { useWs } from '@/lib/workspace';
import { HealthLabel } from '@/features/integrations/IntegrationPages';

export function ConnectorsPage() {
  const ws = useWs();
  const { api } = useAuth();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const canManage = ws.can('connector.manage');
  const list = useCursorList(
    ['connectors', ws.o],
    (cursor) => api.listConnectors(ws.t, ws.o, { limit: 50, cursor }),
    { refetchInterval: 15000 },
  );
  const create = useMutation({
    mutationFn: () =>
      api.createConnector(ws.t, ws.o, { name: name.trim(), description: description.trim() || undefined }),
    onSuccess: (c) => {
      void qc.invalidateQueries({ queryKey: ['connectors', ws.o] });
      navigate(c.id);
    },
  });
  return (
    <div className="container-app py-6">
      <PageHeader
        title="Connectors"
        description="Agents inside your network that deploy rules to private SIEMs over outbound mTLS. SIEM credentials never leave your network."
        actions={
          canManage && (
            <Button variant="primary" leadingIcon={PlusIcon} onClick={() => setOpen(true)}>
              New connector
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
          <Blankslate
            icon={ServerIcon}
            title="No connectors yet"
            action={
              canManage && (
                <Button variant="primary" onClick={() => setOpen(true)}>
                  Create a connector
                </Button>
              )
            }
          >
            Use a connector when your SIEM is not reachable from the internet or credentials must stay
            on-premises.
          </Blankslate>
        </Box>
      ) : (
        <Box>
          {list.items.map((c) => (
            <Link
              key={c.id}
              to={c.id}
              className="box-row flex flex-wrap items-center gap-3 hover:bg-subtle/60"
            >
              <ServerIcon size={20} className="text-done" />
              <div className="min-w-0 flex-1">
                <p className="font-semibold">{c.name}</p>
                <p className="text-xs text-muted">
                  {c.description ?? 'No description'} · last seen <RelativeTime iso={c.lastSeenAt} />
                </p>
              </div>
              {c.status === 'DISABLED' && <Label>Disabled</Label>}
              <HealthLabel health={c.health} />
            </Link>
          ))}
        </Box>
      )}
      <LoadMore {...list.loadMore} />
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="New connector"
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
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="dc1-agent" autoFocus />
          </Field>
          <Field label="Description">
            <Textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
          </Field>
          {create.error ? <ErrorState error={create.error} /> : null}
        </div>
      </Dialog>
    </div>
  );
}

function InstallInstructions({ token }: { token: EnrollmentTokenResponseDto }) {
  const cmd = `export SEP_GATEWAY_URL=${token.gatewayUrl}
export SEP_GATEWAY_CA_FILE=/etc/sep-connector/ca.pem
export SEP_ENROLLMENT_TOKEN=<paste the token>
export SEP_CREDENTIALS_FILE=/etc/sep-connector/credentials.json   # mode 0600
sep-connector run   # enrolls on first start, then heartbeats and runs jobs`;
  return (
    <div className="space-y-2">
      <p className="text-sm font-semibold">Install on the agent host</p>
      <ol className="list-decimal space-y-1 pl-5 text-sm text-muted">
        <li>
          Install the connector agent (container image or binary) and the connector CA certificate from your
          platform administrator.
        </li>
        <li>Put SIEM credentials in a local JSON file (mode 0600) — they never leave the host.</li>
        <li>
          Start the agent with the token below. It is single-use and expires{' '}
          <RelativeTime iso={token.expiresAt} />.
        </li>
      </ol>
      <CodeBlock code={cmd} label="Enrollment commands" />
    </div>
  );
}

export function ConnectorDetailPage() {
  const ws = useWs();
  const { connectorId = '' } = useParams();
  const { api } = useAuth();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [token, setToken] = useState<EnrollmentTokenResponseDto | null>(null);
  const [confirm, setConfirm] = useState<null | 'delete' | { instance: string }>(null);
  const [description, setDescription] = useState<string | null>(null);
  const canManage = ws.can('connector.manage');
  const conn = useQuery({
    queryKey: ['connector', connectorId],
    queryFn: () => api.getConnector(ws.t, ws.o, connectorId),
    refetchInterval: 15000,
  });
  const jobs = useCursorList(['connector-jobs', connectorId], (cursor) =>
    api.listConnectorJobs(ws.t, ws.o, connectorId, { limit: 30, cursor }),
  );
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['connector', connectorId] });
    void qc.invalidateQueries({ queryKey: ['connectors', ws.o] });
  };
  const enroll = useMutation({
    mutationFn: () => api.createEnrollmentToken(ws.t, ws.o, connectorId),
    onSuccess: setToken,
  });
  const update = useMutation({
    mutationFn: (body: { description?: string; status?: 'ACTIVE' | 'DISABLED' }) =>
      api.updateConnector(ws.t, ws.o, connectorId, body),
    onSuccess: () => {
      setDescription(null);
      refresh();
    },
  });
  const revoke = useMutation({
    mutationFn: (instanceId: string) => api.revokeConnectorInstance(ws.t, ws.o, connectorId, instanceId),
    onSuccess: () => {
      toast.success('Agent certificate revoked');
      setConfirm(null);
      refresh();
    },
  });
  const del = useMutation({
    mutationFn: () => api.deleteConnector(ws.t, ws.o, connectorId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['connectors', ws.o] });
      navigate('..', { relative: 'path' });
    },
  });
  if (conn.isPending) return <PageSpinner />;
  if (conn.error)
    return (
      <div className="container-app py-6">
        <ErrorState error={conn.error} />
      </div>
    );
  const c = conn.data;
  const instances = c.instances ?? [];
  return (
    <div className="container-app py-6">
      <Breadcrumbs
        items={[{ label: 'Connectors', to: `/${ws.organization.slug}/connectors` }, { label: c.name }]}
      />
      <div className="mt-4 flex flex-wrap items-center gap-3 border-b border-default pb-4">
        <ServerIcon size={24} className="text-done" />
        <h1 className="text-2xl font-semibold">{c.name}</h1>
        <HealthLabel health={c.health} />
        {c.status === 'DISABLED' && <Label>Disabled</Label>}
        {canManage && (
          <div className="ml-auto flex flex-wrap gap-2">
            <Button
              variant="primary"
              leadingIcon={KeyIcon}
              loading={enroll.isPending}
              onClick={() => enroll.mutate()}
            >
              Generate enrollment token
            </Button>
            <Button
              loading={update.isPending && !!update.variables?.status}
              onClick={() => update.mutate({ status: c.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE' })}
            >
              {c.status === 'ACTIVE' ? 'Disable' : 'Enable'}
            </Button>
            <Button variant="danger" leadingIcon={TrashIcon} onClick={() => setConfirm('delete')}>
              Delete
            </Button>
          </div>
        )}
      </div>
      {enroll.error || update.error ? (
        <ErrorState error={enroll.error ?? update.error} className="mt-4" />
      ) : null}
      {c.health === 'PENDING' && instances.length === 0 && (
        <Flash variant="info" className="mt-4" title="Waiting for the first agent">
          Generate an enrollment token and enroll an agent in your network.
        </Flash>
      )}
      <div className="mt-6 grid gap-8 lg:grid-cols-[1fr_320px]">
        <div className="min-w-0 space-y-6">
          <section>
            <h2 className="mb-2 font-semibold">Agent instances</h2>
            {instances.length === 0 ? (
              <Box>
                <Blankslate compact icon={ServerIcon} title="No agents enrolled" />
              </Box>
            ) : (
              <Box>
                {instances.map((inst) => (
                  <div key={inst.id} className="box-row flex flex-wrap items-center gap-3">
                    <ServerIcon size={16} className="text-muted" />
                    <div className="min-w-0 flex-1">
                      <p className="font-medium">{inst.hostname ?? inst.id.slice(0, 8)}</p>
                      <p className="text-xs text-muted">
                        {inst.version ? `v${inst.version} · ` : ''}enrolled{' '}
                        <RelativeTime iso={inst.createdAt} /> · last seen{' '}
                        <RelativeTime iso={inst.lastSeenAt} />
                      </p>
                    </div>
                    <Label tone={inst.status === 'ACTIVE' ? 'success' : 'neutral'}>
                      {inst.status.toLowerCase()}
                    </Label>
                    {canManage && inst.status === 'ACTIVE' && (
                      <Button size="sm" variant="danger" onClick={() => setConfirm({ instance: inst.id })}>
                        Revoke
                      </Button>
                    )}
                  </div>
                ))}
              </Box>
            )}
          </section>
          <section>
            <h2 className="mb-2 font-semibold">Jobs</h2>
            {jobs.isPending ? (
              <SkeletonRows />
            ) : jobs.items.length === 0 ? (
              <Box>
                <Blankslate compact title="No jobs yet">
                  Deployments through this connector appear here.
                </Blankslate>
              </Box>
            ) : (
              <Box>
                {jobs.items.map((j) => (
                  <div key={j.id} className="box-row flex items-center gap-3 text-sm">
                    <code className="font-mono text-xs">{j.type}</code>
                    <Label
                      tone={j.status === 'SUCCEEDED' ? 'success' : j.status === 'FAILED' ? 'danger' : 'info'}
                    >
                      {j.status.toLowerCase()}
                    </Label>
                    <span className="ml-auto text-xs text-muted">
                      <RelativeTime iso={j.createdAt} />
                    </span>
                  </div>
                ))}
              </Box>
            )}
            <LoadMore {...jobs.loadMore} />
          </section>
        </div>
        <aside>
          <Box header={<span className="font-semibold">Details</span>}>
            <div className="space-y-3 p-4">
              {description !== null ? (
                <div className="space-y-2">
                  <Textarea
                    rows={2}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    aria-label="Description"
                  />
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      variant="primary"
                      loading={update.isPending}
                      onClick={() => update.mutate({ description: description.trim() })}
                    >
                      Save
                    </Button>
                    <Button size="sm" onClick={() => setDescription(null)}>
                      Cancel
                    </Button>
                  </div>
                </div>
              ) : (
                <p className="text-sm">
                  {c.description ?? <span className="italic text-muted">No description</span>}{' '}
                  {canManage && (
                    <button
                      type="button"
                      className="link text-xs"
                      onClick={() => setDescription(c.description ?? '')}
                    >
                      Edit
                    </button>
                  )}
                </p>
              )}
              <KeyValue
                items={[
                  { label: 'Health since', value: <RelativeTime iso={c.healthChangedAt} /> },
                  { label: 'Last seen', value: <RelativeTime iso={c.lastSeenAt} /> },
                  { label: 'Created', value: <RelativeTime iso={c.createdAt} /> },
                ]}
              />
            </div>
          </Box>
        </aside>
      </div>
      <SecretDialog
        open={!!token}
        onClose={() => setToken(null)}
        title="Enrollment token"
        secret={token?.token}
        description="Single-use token for enrolling one agent. It is not shown again."
        extra={token && <InstallInstructions token={token} />}
      />
      <ConfirmDialog
        open={typeof confirm === 'object' && confirm !== null}
        onOpenChange={(o) => !o && setConfirm(null)}
        title="Revoke this agent?"
        confirmLabel="Revoke"
        danger
        pending={revoke.isPending}
        error={revoke.error}
        onConfirm={() => typeof confirm === 'object' && confirm && revoke.mutate(confirm.instance)}
      >
        Its certificate is rejected on the next request. Enroll a new agent to replace it.
      </ConfirmDialog>
      <ConfirmDialog
        open={confirm === 'delete'}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={`Delete ${c.name}?`}
        confirmLabel="Delete connector"
        danger
        confirmText={c.name}
        pending={del.isPending}
        error={del.error}
        onConfirm={() => del.mutate()}
      >
        All enrolled agents are revoked. Integrations using it stop working.
      </ConfirmDialog>
    </div>
  );
}
