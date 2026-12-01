import {
  CheckCircleFillIcon,
  CircleIcon,
  HistoryIcon,
  RocketIcon,
  StopIcon,
  XCircleFillIcon,
} from '@primer/octicons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { clsx } from 'clsx';
import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { Button, ButtonLink } from '@/components/ui/Button';
import { Avatar, Box, CodeBlock, KeyValue, Label, RelativeTime } from '@/components/ui/Display';
import { Blankslate, ErrorState, Flash, PageSpinner, SkeletonRows, Spinner } from '@/components/ui/Feedback';
import { Field, Input, Select } from '@/components/ui/Form';
import { Breadcrumbs, LoadMore, PageHeader } from '@/components/ui/Navigation';
import { ConfirmDialog, Dialog } from '@/components/ui/Overlay';
import { isApiError } from '@/lib/api/client';
import type { DeploymentDto } from '@/lib/api/types';
import { useAuth } from '@/lib/auth/AuthProvider';
import { shortSha } from '@/lib/format';
import { pollWhile } from '@/lib/query';
import { useCursorList } from '@/lib/useCursorList';
import { useWs } from '@/lib/workspace';
import { EnvLabel } from '@/features/integrations/IntegrationPages';
import { SeverityLabel } from '@/features/rules/RulePages';
import {
  DEPLOYMENT_STATUSES,
  DeploymentStatusLabel,
  deploymentStatusLabel,
  isDeploymentFinal,
} from './status';

export function DeploymentsPage() {
  const ws = useWs();
  const { api } = useAuth();
  const [params, setParams] = useSearchParams();
  const status = params.get('status') ?? '';
  const integrationId = params.get('integrationId') ?? '';
  const integrations = useQuery({
    queryKey: ['integrations', ws.o, 'pick'],
    queryFn: () => api.listIntegrations(ws.t, ws.o, { limit: 100 }),
  });
  const list = useCursorList(
    ['deployments', ws.o, status, integrationId],
    (cursor) =>
      api.listDeployments(ws.t, ws.o, {
        limit: 30,
        cursor,
        status: status || undefined,
        integrationId: integrationId || undefined,
      }),
    {
      refetchInterval: 5000,
    },
  );
  const setFilter = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    setParams(next, { replace: true });
  };
  const integName = (id: string) => integrations.data?.items.find((i) => i.id === id)?.name ?? 'Integration';
  return (
    <div className="container-app py-6">
      <PageHeader
        title="Deployments"
        description="Rule deployments to your SIEMs, with approvals and full history."
        actions={
          <>
            <ButtonLink to="../settings/deployment-policy" relative="path">
              Approval policy
            </ButtonLink>
            <ButtonLink to="new" variant="primary" leadingIcon={RocketIcon}>
              New deployment
            </ButtonLink>
          </>
        }
      />
      <div className="mb-4 flex flex-wrap gap-2">
        <Select
          className="w-auto"
          value={status}
          onChange={(e) => setFilter('status', e.target.value)}
          aria-label="Status"
        >
          <option value="">All statuses</option>
          {DEPLOYMENT_STATUSES.map((s) => (
            <option key={s} value={s}>
              {deploymentStatusLabel(s)}
            </option>
          ))}
        </Select>
        <Select
          className="w-auto"
          value={integrationId}
          onChange={(e) => setFilter('integrationId', e.target.value)}
          aria-label="Integration"
        >
          <option value="">All integrations</option>
          {(integrations.data?.items ?? []).map((i) => (
            <option key={i.id} value={i.id}>
              {i.name}
            </option>
          ))}
        </Select>
      </div>
      {list.isPending ? (
        <SkeletonRows rows={6} />
      ) : list.error ? (
        <ErrorState error={list.error} />
      ) : list.items.length === 0 ? (
        <Box>
          <Blankslate
            icon={RocketIcon}
            title="No deployments"
            action={
              <ButtonLink to="new" variant="primary">
                Deploy a rule
              </ButtonLink>
            }
          >
            Deploy a validated rule to an integration. Production deployments follow your approval policy.
          </Blankslate>
        </Box>
      ) : (
        <Box>
          {list.items.map((d) => (
            <Link
              key={d.id}
              to={d.id}
              className="box-row flex flex-wrap items-center gap-3 hover:bg-subtle/60"
            >
              <RocketIcon size={16} className="text-muted" />
              <div className="min-w-0 flex-1">
                <p className="font-semibold">
                  {d.action === 'DEPLOY' ? '' : `${d.action.toLowerCase()} · `}
                  {d.rule.name}
                </p>
                <p className="text-xs text-muted">
                  {integName(d.integrationId)} ·{' '}
                  <span className="font-mono">{shortSha(d.rule.commitSha)}</span> ·{' '}
                  <RelativeTime iso={d.createdAt} />
                </p>
              </div>
              <SeverityLabel severity={d.rule.severity} />
              <EnvLabel env={d.environment} />
              {d.status === 'PENDING_APPROVAL' && (
                <span className="text-xs text-muted">
                  {d.approvals.filter((a) => a.decision === 'APPROVE').length}/{d.requiredApprovals} approvals
                </span>
              )}
              <DeploymentStatusLabel status={d.status} />
            </Link>
          ))}
        </Box>
      )}
      <LoadMore {...list.loadMore} />
    </div>
  );
}

export function NewDeploymentPage() {
  const ws = useWs();
  const { api } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const integrations = useQuery({
    queryKey: ['integrations', ws.o, 'pick'],
    queryFn: () => api.listIntegrations(ws.t, ws.o, { limit: 100 }),
  });
  const repos = useQuery({
    queryKey: ['repos', ws.o, 'all'],
    queryFn: () => api.listRepositories(ws.t, ws.o, { limit: 100 }),
  });
  const policy = useQuery({
    queryKey: ['deployment-policy', ws.o],
    queryFn: () => api.getDeploymentPolicy(ws.t, ws.o),
    retry: false,
  });
  const [integrationId, setIntegrationId] = useState('');
  const [repositoryId, setRepositoryId] = useState(params.get('repositoryId') ?? '');
  const [ruleId, setRuleId] = useState(params.get('ruleId') ?? '');
  const [action, setAction] = useState<'DEPLOY' | 'UNDEPLOY'>('DEPLOY');
  const [ruleFilter, setRuleFilter] = useState('');
  const effIntegration =
    integrationId || integrations.data?.items.find((i) => i.status === 'ACTIVE')?.id || '';
  const effRepo = repositoryId || repos.data?.items[0]?.id || '';
  const rules = useQuery({
    queryKey: ['repo-rules', effRepo, 'deploy', ruleFilter],
    queryFn: () => api.listRepoRules(ws.t, effRepo, { limit: 50, q: ruleFilter || undefined }),
    enabled: !!effRepo,
  });
  const integ = integrations.data?.items.find((i) => i.id === effIntegration);
  const create = useMutation({
    mutationFn: () =>
      api.createDeployment(
        ws.t,
        ws.o,
        { integrationId: effIntegration, repositoryId: effRepo, ruleId, action },
        crypto.randomUUID(),
      ),
    onSuccess: (d) => navigate(`../${d.id}`, { relative: 'path' }),
  });
  if (integrations.isPending || repos.isPending) return <PageSpinner />;
  const needsPolicy = policy.error && isApiError(policy.error) && policy.error.status === 404;
  const required = integ
    ? integ.environment === 'PRODUCTION'
      ? policy.data?.productionApprovals
      : policy.data?.nonProductionApprovals
    : undefined;
  return (
    <div className="container-narrow max-w-[760px] py-6">
      <PageHeader
        title="New deployment"
        description="A deployment ships the committed version of a rule to one integration."
      />
      {(integrations.data?.items.length ?? 0) === 0 ? (
        <Flash
          variant="info"
          title="Connect a SIEM first"
          action={
            <ButtonLink to="../../integrations/new" relative="path" size="sm">
              New integration
            </ButtonLink>
          }
        >
          Deployments target an integration (Splunk or Cortex XSIAM).
        </Flash>
      ) : (
        <div className="space-y-5">
          {needsPolicy && (
            <Flash
              variant="warning"
              title="No approval policy yet"
              action={
                <ButtonLink to="../../settings/deployment-policy" relative="path" size="sm">
                  Set policy
                </ButtonLink>
              }
            >
              A workspace administrator must define how many approvals deployments need.
            </Flash>
          )}
          <Field label="Integration" required>
            <Select value={effIntegration} onChange={(e) => setIntegrationId(e.target.value)}>
              {integrations.data!.items.map((i) => (
                <option key={i.id} value={i.id} disabled={i.status !== 'ACTIVE'}>
                  {i.name} ({i.environment.toLowerCase()}){i.status !== 'ACTIVE' ? ' — disabled' : ''}
                </option>
              ))}
            </Select>
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Repository" required>
              <Select
                value={effRepo}
                onChange={(e) => {
                  setRepositoryId(e.target.value);
                  setRuleId('');
                }}
              >
                {repos.data!.items.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Action">
              <Select value={action} onChange={(e) => setAction(e.target.value as typeof action)}>
                <option value="DEPLOY">Deploy (create or update)</option>
                <option value="UNDEPLOY">Undeploy (remove from SIEM)</option>
              </Select>
            </Field>
          </div>
          <div className="space-y-2">
            <p className="text-sm font-semibold">
              Rule <span className="text-danger">*</span>
            </p>
            <Input
              placeholder="Filter rules…"
              value={ruleFilter}
              onChange={(e) => setRuleFilter(e.target.value)}
              aria-label="Filter rules"
            />
            <div className="box max-h-[320px] overflow-y-auto">
              {rules.isPending ? (
                <div className="p-4">
                  <Spinner />
                </div>
              ) : (rules.data?.items ?? []).length === 0 ? (
                <p className="p-4 text-sm text-muted">No rules in this repository.</p>
              ) : (
                rules.data!.items.map((r) => {
                  return (
                    <label
                      key={r.id}
                      className={clsx(
                        'box-row flex cursor-pointer items-center gap-3',
                        ruleId === r.id && 'bg-brand-subtle/60',
                      )}
                    >
                      <input
                        type="radio"
                        name="rule"
                        className="accent-[var(--brand)]"
                        checked={ruleId === r.id}
                        onChange={() => setRuleId(r.id)}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block font-medium">{r.name}</span>
                        <span className="block text-xs text-muted">
                          {r.dialect ?? r.queryLanguage} · {r.path}
                        </span>
                      </span>
                      <SeverityLabel severity={r.severity} />
                      {r.validationStatus !== 'VALID' && (
                        <Label tone={r.validationStatus === 'INVALID' ? 'danger' : 'warning'}>
                          {r.validationStatus.toLowerCase()}
                        </Label>
                      )}
                    </label>
                  );
                })
              )}
            </div>
          </div>
          {integ && required !== undefined && (
            <p className="text-sm text-muted">
              This {integ.environment.toLowerCase()} deployment needs{' '}
              <strong className="text-fg">{required}</strong> approval{required === 1 ? '' : 's'} before it
              runs.
            </p>
          )}
          {create.error ? (
            <ErrorState
              error={create.error}
              title={
                isApiError(create.error) && create.error.code === 'RULE_NOT_DEPLOYABLE'
                  ? 'This rule cannot be deployed to this integration'
                  : undefined
              }
            />
          ) : null}
          <div className="flex justify-end">
            <Button
              variant="primary"
              leadingIcon={RocketIcon}
              disabled={!effIntegration || !ruleId}
              loading={create.isPending}
              onClick={() => create.mutate()}
            >
              Request deployment
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function Timeline({ d }: { d: DeploymentDto }) {
  const approvals = d.approvals.filter((a) => a.decision === 'APPROVE').length;
  const steps: { label: string; state: 'done' | 'active' | 'todo' | 'failed'; at?: string | null }[] = [
    { label: 'Requested', state: 'done', at: d.createdAt },
    {
      label:
        d.requiredApprovals > 0 ? `Approved (${approvals}/${d.requiredApprovals})` : 'No approval required',
      state:
        d.status === 'REJECTED'
          ? 'failed'
          : d.status === 'PENDING_APPROVAL'
            ? 'active'
            : d.status === 'CANCELLED' && !d.approvedAt
              ? 'todo'
              : 'done',
      at: d.approvedAt,
    },
    {
      label: 'Running',
      state: d.status === 'RUNNING' || d.status === 'QUEUED' ? 'active' : d.startedAt ? 'done' : 'todo',
      at: d.startedAt,
    },
    {
      label:
        d.status === 'FAILED'
          ? 'Failed'
          : d.status === 'CANCELLED'
            ? 'Cancelled'
            : d.status === 'REJECTED'
              ? 'Rejected'
              : 'Succeeded',
      state:
        d.status === 'SUCCEEDED'
          ? 'done'
          : ['FAILED', 'CANCELLED', 'REJECTED'].includes(d.status)
            ? 'failed'
            : 'todo',
      at: d.completedAt,
    },
  ];
  return (
    <ol className="space-y-3">
      {steps.map((s, i) => (
        <li key={i} className="flex items-center gap-3 text-sm">
          {s.state === 'done' ? (
            <CheckCircleFillIcon size={18} className="text-success" />
          ) : s.state === 'failed' ? (
            <XCircleFillIcon size={18} className="text-danger" />
          ) : s.state === 'active' ? (
            <Spinner size={18} className="text-accent" />
          ) : (
            <CircleIcon size={18} className="text-faint" />
          )}
          <span className={s.state === 'todo' ? 'text-muted' : 'font-medium'}>{s.label}</span>
          {s.at && (
            <span className="ml-auto text-xs text-muted">
              <RelativeTime iso={s.at} />
            </span>
          )}
        </li>
      ))}
    </ol>
  );
}

export function DeploymentDetailPage() {
  const ws = useWs();
  const { deploymentId = '' } = useParams();
  const { api, me } = useAuth();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [decision, setDecision] = useState<null | 'approve' | 'reject'>(null);
  const [comment, setComment] = useState('');
  const [confirm, setConfirm] = useState<null | 'cancel' | 'rollback'>(null);
  const dep = useQuery({
    queryKey: ['deployment', deploymentId],
    queryFn: () => api.getDeployment(ws.t, ws.o, deploymentId),
    refetchInterval: (q) => pollWhile(!!q.state.data && !isDeploymentFinal(q.state.data.status), 3000),
  });
  const logs = useCursorList(
    ['deployment-logs', deploymentId],
    (cursor) => api.listDeploymentLogs(ws.t, ws.o, deploymentId, { limit: 100, cursor }),
    {
      refetchInterval: dep.data && !isDeploymentFinal(dep.data.status) ? 3000 : false,
    },
  );
  const integ = useQuery({
    queryKey: ['integration', dep.data?.integrationId],
    queryFn: () => api.getIntegration(ws.t, ws.o, dep.data!.integrationId),
    enabled: !!dep.data,
  });
  const repo = useQuery({
    queryKey: ['repository-by-id', dep.data?.rule.repositoryId],
    queryFn: () => api.getRepository(ws.t, dep.data!.rule.repositoryId),
    enabled: !!dep.data,
  });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['deployment', deploymentId] });
    void qc.invalidateQueries({ queryKey: ['deployment-logs', deploymentId] });
    void qc.invalidateQueries({ queryKey: ['deployments', ws.o] });
    void qc.invalidateQueries({ queryKey: ['dashboard'] });
  };
  const decide = useMutation({
    mutationFn: () =>
      decision === 'approve'
        ? api.approveDeployment(ws.t, ws.o, deploymentId, comment || undefined)
        : api.rejectDeployment(ws.t, ws.o, deploymentId, comment || undefined),
    onSuccess: () => {
      toast.success(decision === 'approve' ? 'Approved' : 'Rejected');
      setDecision(null);
      setComment('');
      refresh();
    },
  });
  const cancel = useMutation({
    mutationFn: () => api.cancelDeployment(ws.t, ws.o, deploymentId),
    onSuccess: () => {
      setConfirm(null);
      refresh();
    },
  });
  const rollback = useMutation({
    mutationFn: () => api.rollbackDeployment(ws.t, ws.o, deploymentId),
    onSuccess: (d) => {
      setConfirm(null);
      toast.success('Rollback requested');
      navigate(`../${d.id}`, { relative: 'path' });
    },
  });
  if (dep.isPending) return <PageSpinner />;
  if (dep.error)
    return (
      <div className="container-app py-6">
        <ErrorState error={dep.error} />
      </div>
    );
  const d = dep.data;
  const isRequester = d.requestedByUserId === me?.id;
  const alreadyDecided = d.approvals.some((a) => a.userId === me?.id);
  const canApprove =
    d.status === 'PENDING_APPROVAL' &&
    ws.can('deployment.approve') &&
    !alreadyDecided &&
    (!isRequester || d.allowSelfApproval);
  return (
    <div className="container-app py-6">
      <Breadcrumbs
        items={[
          { label: 'Deployments', to: `/${ws.organization.slug}/deployments` },
          { label: d.id.slice(0, 8) },
        ]}
      />
      <div className="mt-4 flex flex-wrap items-center gap-3 border-b border-default pb-4">
        <RocketIcon size={24} className="text-accent" />
        <h1 className="text-2xl font-semibold">
          {d.action === 'DEPLOY' ? 'Deploy' : d.action === 'UNDEPLOY' ? 'Undeploy' : 'Roll back'} “
          {d.rule.name}”
        </h1>
        <DeploymentStatusLabel status={d.status} />
        <div className="ml-auto flex flex-wrap gap-2">
          {canApprove && (
            <>
              <Button variant="danger" onClick={() => setDecision('reject')}>
                Reject
              </Button>
              <Button variant="primary" onClick={() => setDecision('approve')}>
                Approve
              </Button>
            </>
          )}
          {['PENDING_APPROVAL', 'QUEUED'].includes(d.status) &&
            (isRequester || ws.can('deployment.approve')) && (
              <Button leadingIcon={StopIcon} onClick={() => setConfirm('cancel')}>
                Cancel
              </Button>
            )}
          {d.status === 'SUCCEEDED' && d.action === 'DEPLOY' && (
            <Button leadingIcon={HistoryIcon} onClick={() => setConfirm('rollback')}>
              Roll back
            </Button>
          )}
        </div>
      </div>
      {d.status === 'PENDING_APPROVAL' && isRequester && !d.allowSelfApproval && (
        <Flash variant="info" className="mt-4">
          Waiting for another approver — you requested this deployment, so you cannot approve it.
        </Flash>
      )}
      {d.errorCode && (
        <Flash variant="danger" className="mt-4" title="Deployment failed">
          Error <code className="font-mono">{d.errorCode}</code> after {d.attempts} attempt
          {d.attempts === 1 ? '' : 's'}. See the log below.
        </Flash>
      )}
      <div className="mt-6 grid gap-8 lg:grid-cols-[1fr_340px]">
        <div className="min-w-0 space-y-6">
          <section>
            <h2 className="mb-2 font-semibold">
              Rule snapshot{' '}
              <span className="font-normal text-muted">
                · {d.rule.dialect} · commit {shortSha(d.rule.commitSha)}
              </span>
            </h2>
            <CodeBlock code={d.rule.query} label="Deployed query" className="max-h-[360px]" />
          </section>
          <section>
            <h2 className="mb-2 font-semibold">Log</h2>
            {logs.items.length === 0 ? (
              <Box>
                <Blankslate compact title="No log entries yet" />
              </Box>
            ) : (
              <div className="box overflow-hidden font-mono text-[12px]">
                {logs.items.map((l) => (
                  <div key={l.id} className="flex gap-3 border-t border-default px-3 py-1.5 first:border-t-0">
                    <span className="shrink-0 text-muted">{new Date(l.createdAt).toLocaleTimeString()}</span>
                    <span
                      className={clsx(
                        'w-12 shrink-0 uppercase',
                        l.level === 'error'
                          ? 'text-danger'
                          : l.level === 'warn'
                            ? 'text-warning'
                            : 'text-muted',
                      )}
                    >
                      {l.level}
                    </span>
                    <span className="shrink-0 text-brand-fg">{l.event}</span>
                    <span className="min-w-0 break-words">{l.message}</span>
                  </div>
                ))}
              </div>
            )}
            <LoadMore {...logs.loadMore} />
          </section>
        </div>
        <aside className="space-y-4">
          <Box header={<span className="font-semibold">Progress</span>}>
            <div className="p-4">
              <Timeline d={d} />
            </div>
          </Box>
          <Box header={<span className="font-semibold">Approvals</span>}>
            <div className="p-4 text-sm">
              {d.approvals.length === 0 ? (
                <p className="text-muted">
                  {d.requiredApprovals
                    ? `${d.requiredApprovals} approval(s) required.`
                    : 'No approvals required.'}
                </p>
              ) : (
                <ul className="space-y-3">
                  {d.approvals.map((a) => (
                    <li key={a.userId} className="flex gap-2">
                      <Avatar name={a.username ?? a.userId} size={20} />
                      <div>
                        <p>
                          <strong>{a.username ?? 'Reviewer'}</strong>{' '}
                          {a.decision === 'APPROVE' ? (
                            <span className="text-success">approved</span>
                          ) : (
                            <span className="text-danger">rejected</span>
                          )}{' '}
                          <RelativeTime iso={a.createdAt} className="text-muted" />
                        </p>
                        {a.comment && <p className="text-muted">“{a.comment}”</p>}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </Box>
          <Box header={<span className="font-semibold">Details</span>}>
            <div className="p-4">
              <KeyValue
                items={[
                  {
                    label: 'Integration',
                    value: integ.data ? (
                      <Link to={`/${ws.organization.slug}/integrations/${integ.data.id}`} className="link">
                        {integ.data.name}
                      </Link>
                    ) : (
                      '…'
                    ),
                  },
                  { label: 'Environment', value: <EnvLabel env={d.environment} /> },
                  { label: 'Execution', value: d.executionMode.toLowerCase() },
                  {
                    label: 'Rule',
                    value: repo.data ? (
                      <Link to={`/${repo.data.fullName}/rules/${d.rule.ruleId}`} className="link">
                        {d.rule.name}
                      </Link>
                    ) : (
                      d.rule.name
                    ),
                  },
                  { label: 'Severity', value: <SeverityLabel severity={d.rule.severity} /> },
                  {
                    label: 'External ID',
                    value: d.externalId ? (
                      <code className="break-all font-mono text-xs">{d.externalId}</code>
                    ) : (
                      '—'
                    ),
                  },
                  ...(d.rollbackOfId
                    ? [
                        {
                          label: 'Rolls back',
                          value: (
                            <Link to={`../${d.rollbackOfId}`} relative="path" className="link">
                              {d.rollbackOfId.slice(0, 8)}
                            </Link>
                          ),
                        },
                      ]
                    : []),
                ]}
              />
            </div>
          </Box>
        </aside>
      </div>
      <Dialog
        open={!!decision}
        onOpenChange={(o) => !o && setDecision(null)}
        title={decision === 'approve' ? 'Approve deployment' : 'Reject deployment'}
        footer={
          <>
            <Button onClick={() => setDecision(null)}>Cancel</Button>
            <Button
              variant={decision === 'approve' ? 'primary' : 'danger'}
              loading={decide.isPending}
              onClick={() => decide.mutate()}
            >
              {decision === 'approve' ? 'Approve' : 'Reject'}
            </Button>
          </>
        }
      >
        <Field label="Comment" hint="Optional, visible in the deployment history">
          <Input value={comment} onChange={(e) => setComment(e.target.value)} autoFocus />
        </Field>
        {decide.error ? <ErrorState error={decide.error} className="mt-3" /> : null}
      </Dialog>
      <ConfirmDialog
        open={confirm === 'cancel'}
        onOpenChange={(o) => !o && setConfirm(null)}
        title="Cancel this deployment?"
        confirmLabel="Cancel deployment"
        pending={cancel.isPending}
        error={cancel.error}
        onConfirm={() => cancel.mutate()}
      />
      <ConfirmDialog
        open={confirm === 'rollback'}
        onOpenChange={(o) => !o && setConfirm(null)}
        title="Roll back to the previous version?"
        confirmLabel="Request rollback"
        pending={rollback.isPending}
        error={rollback.error}
        onConfirm={() => rollback.mutate()}
      >
        A new rollback deployment is created and follows the same approval policy.
      </ConfirmDialog>
    </div>
  );
}
