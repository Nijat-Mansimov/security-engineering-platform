import {
  AlertIcon,
  CheckCircleFillIcon,
  GitCommitIcon,
  GlobeIcon,
  HistoryIcon,
  RocketIcon,
  SearchIcon,
  ShieldCheckIcon,
  SyncIcon,
  XCircleFillIcon,
  XIcon,
} from '@primer/octicons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { clsx } from 'clsx';
import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { AppFrame, RequireAuth } from '@/components/layout/Layouts';
import { AppHeader } from '@/components/layout/AppHeader';
import { Button, ButtonLink } from '@/components/ui/Button';
import { Box, CodeBlock, KeyValue, Label, RelativeTime, type Tone } from '@/components/ui/Display';
import { Blankslate, ErrorState, Flash, PageSpinner, Skeleton, SkeletonRows } from '@/components/ui/Feedback';
import { SearchInput, Select, Textarea } from '@/components/ui/Form';
import { Breadcrumbs, LoadMore, PageHeader } from '@/components/ui/Navigation';
import { FilterMenu } from '@/components/ui/Overlay';
import { pollWhile } from '@/lib/query';
import type {
  RuleSearchItemDto,
  RuleSeverity,
  RuleSummaryDto,
  ValidationIssueDto,
  ValidationStatus,
} from '@/lib/api/types';
import { useAuth } from '@/lib/auth/AuthProvider';
import { shortSha } from '@/lib/format';
import { useCursorList } from '@/lib/useCursorList';
import { useWs } from '@/lib/workspace';
import { useRepo } from '@/features/repository/useRepository';
import { SearchTabs } from '@/features/search/SearchPages';

/* ------------------------------- Shared bits ------------------------------- */

const SEVERITIES: RuleSeverity[] = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFORMATIONAL'];
const sevColor: Record<RuleSeverity, string> = {
  CRITICAL: 'var(--sev-critical)',
  HIGH: 'var(--sev-high)',
  MEDIUM: 'var(--sev-medium)',
  LOW: 'var(--sev-low)',
  INFORMATIONAL: 'var(--sev-info)',
};

export function SeverityLabel({ severity }: { severity: RuleSeverity | null }) {
  if (!severity) return <Label>No severity</Label>;
  const c = sevColor[severity];
  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-full border px-2 text-xs font-medium leading-5"
      style={{
        borderColor: `color-mix(in srgb, ${c} 45%, transparent)`,
        color: c,
        background: `color-mix(in srgb, ${c} 10%, transparent)`,
      }}
    >
      <span className="h-1.5 w-1.5 rounded-full" style={{ background: c }} />
      {severity.charAt(0) + severity.slice(1).toLowerCase()}
    </span>
  );
}

const valMeta: Record<ValidationStatus, { tone: Tone; icon: typeof AlertIcon; label: string }> = {
  VALID: { tone: 'success', icon: CheckCircleFillIcon, label: 'Valid' },
  WARNING: { tone: 'warning', icon: AlertIcon, label: 'Warnings' },
  INVALID: { tone: 'danger', icon: XCircleFillIcon, label: 'Invalid' },
};

export function ValidationLabel({ status }: { status: ValidationStatus }) {
  const m = valMeta[status];
  return (
    <Label tone={m.tone} icon={m.icon}>
      {m.label}
    </Label>
  );
}

function IssueList({ issues }: { issues: ValidationIssueDto[] }) {
  if (issues.length === 0)
    return (
      <p className="flex items-center gap-2 text-sm text-success">
        <CheckCircleFillIcon size={16} /> No issues found
      </p>
    );
  return (
    <ul className="space-y-2">
      {issues.map((i, idx) => (
        <li key={idx} className="flex gap-2 text-sm">
          {i.severity === 'error' ? (
            <XCircleFillIcon size={16} className="mt-0.5 shrink-0 text-danger" />
          ) : (
            <AlertIcon size={16} className="mt-0.5 shrink-0 text-warning" />
          )}
          <span>
            {i.field && <code className="mr-1 font-mono text-xs">{i.field}</code>}
            {i.message} <span className="text-xs text-muted">({i.code})</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

interface Filters {
  q: string;
  severity: string;
  validationStatus: string;
  tactic: string;
  technique: string;
  language: string;
}

function useFilters(): [Filters, (patch: Partial<Filters>) => void] {
  const [params, setParams] = useSearchParams();
  const f: Filters = {
    q: params.get('q') ?? '',
    severity: params.get('severity') ?? '',
    validationStatus: params.get('validationStatus') ?? '',
    tactic: params.get('tactic') ?? '',
    technique: params.get('technique') ?? '',
    language: params.get('language') ?? '',
  };
  const set = (patch: Partial<Filters>) => {
    const next = { ...f, ...patch };
    setParams(Object.fromEntries(Object.entries(next).filter(([, v]) => v)), { replace: true });
  };
  return [f, set];
}

const toQuery = (f: Filters) => ({
  q: f.q || undefined,
  severity: f.severity ? [f.severity] : undefined,
  validationStatus: f.validationStatus || undefined,
  tactic: f.tactic || undefined,
  technique: f.technique || undefined,
  language: f.language || undefined,
});

function FilterBar({ f, set }: { f: Filters; set: (p: Partial<Filters>) => void }) {
  const { api } = useAuth();
  const tactics = useQuery({
    queryKey: ['mitre-tactics'],
    queryFn: () => api.listMitreTactics(),
    staleTime: Infinity,
  });
  const [text, setText] = useState(f.q);
  const active = Boolean(f.severity || f.validationStatus || f.tactic || f.technique || f.language || f.q);
  return (
    <div className="mb-4 space-y-3">
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          set({ q: text.trim() });
        }}
      >
        <SearchInput
          className="flex-1"
          placeholder="Search by name, description or query text…"
          value={text}
          onChange={(e) => setText(e.target.value)}
          aria-label="Search rules"
        />
        <Button type="submit" variant="primary">
          Search
        </Button>
      </form>
      <div className="flex flex-wrap items-center gap-2">
        <FilterMenu
          label="Severity"
          value={f.severity}
          onChange={(severity) => set({ severity })}
          options={SEVERITIES.map((s) => ({ value: s, label: s.charAt(0) + s.slice(1).toLowerCase() }))}
        />
        <FilterMenu
          label="Validation"
          value={f.validationStatus}
          onChange={(validationStatus) => set({ validationStatus })}
          options={[
            { value: 'VALID', label: 'Valid' },
            { value: 'WARNING', label: 'Warnings' },
            { value: 'INVALID', label: 'Invalid' },
          ]}
        />
        <FilterMenu
          label="Tactic"
          value={f.tactic}
          onChange={(tactic) => set({ tactic })}
          options={(tactics.data?.items ?? []).map((t) => ({ value: t.id, label: t.name }))}
        />
        <FilterMenu
          label="Language"
          value={f.language}
          onChange={(language) => set({ language })}
          options={[
            { value: 'xql', label: 'XQL' },
            { value: 'spl', label: 'SPL' },
            { value: 'kql', label: 'KQL' },
            { value: 'sigma', label: 'Sigma' },
          ]}
        />
        {f.technique && (
          <button
            type="button"
            onClick={() => set({ technique: '' })}
            className="inline-flex h-8 items-center gap-1 rounded-md border border-brand/50 bg-brand-subtle px-3 text-sm"
            aria-label={`Remove technique filter ${f.technique}`}
          >
            <span className="text-muted">Technique</span>
            <span className="font-mono font-semibold">{f.technique}</span>
            <XIcon size={14} className="text-muted" />
          </button>
        )}
        {active && (
          <button
            type="button"
            className="ml-1 inline-flex items-center gap-1 text-sm text-muted hover:text-fg"
            onClick={() => {
              setText('');
              set({ q: '', severity: '', validationStatus: '', tactic: '', technique: '', language: '' });
            }}
          >
            <XIcon size={14} /> Clear filters
          </button>
        )}
      </div>
    </div>
  );
}

function RuleRow({
  rule,
  to,
  repoName,
}: {
  rule: RuleSummaryDto | RuleSearchItemDto;
  to: string;
  repoName?: string;
}) {
  return (
    <div className="box-row flex flex-wrap items-start gap-3 hover:bg-subtle/50">
      <ShieldCheckIcon size={16} className="mt-1 text-muted" />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <Link to={to} className="font-semibold hover:text-brand-fg">
            {rule.name}
          </Link>
          <SeverityLabel severity={rule.severity} />
          <ValidationLabel status={rule.validationStatus} />
          {'deploymentStatus' in rule && rule.deploymentStatus !== 'NOT_DEPLOYED' && (
            <Label
              tone={
                rule.deploymentStatus === 'DEPLOYED'
                  ? 'brand'
                  : rule.deploymentStatus === 'FAILED'
                    ? 'danger'
                    : 'info'
              }
              icon={RocketIcon}
            >
              {rule.deploymentStatus.toLowerCase()}
            </Label>
          )}
        </div>
        <p className="mt-1 text-xs text-muted">
          {repoName && <span className="font-medium text-fg/80">{repoName} · </span>}
          <span className="font-mono">{rule.path}</span> · {rule.queryLanguage.toUpperCase()}
          {rule.status ? ` · ${rule.status.toLowerCase()}` : ''}
        </p>
        {rule.techniques.length > 0 && (
          <div className="mt-1.5 flex flex-wrap gap-1">
            {rule.techniques.slice(0, 6).map((t) => (
              <Label key={t} tone="brand">
                {t}
              </Label>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/* ---------------------------- Repository rules ----------------------------- */

export function RepoRulesPage() {
  const { repository, t, r } = useRepo();
  const { api } = useAuth();
  const [f, set] = useFilters();
  const status = useQuery({
    queryKey: ['index-status', r],
    queryFn: () => api.getRuleIndexStatus(t, r),
    refetchInterval: (q) => pollWhile(q.state.data?.status === 'INDEXING', 3000),
  });
  const list = useCursorList(['repo-rules', r, f], (cursor) =>
    api.listRepoRules(t, r, { limit: 50, cursor, ...toQuery(f) }),
  );
  return (
    <div className="container-app py-6">
      <PageHeader
        title="Detection rules"
        description={
          <>
            Indexed from <code className="font-mono">{repository.defaultBranch}</code>
          </>
        }
        actions={
          <>
            <ButtonLink to="status" leadingIcon={HistoryIcon}>
              Index & validation
            </ButtonLink>
            <ButtonLink to="validate" leadingIcon={ShieldCheckIcon}>
              Validate a rule
            </ButtonLink>
          </>
        }
      />
      {status.data?.status === 'INDEXING' && (
        <Flash variant="info" className="mb-4">
          Indexing the latest push… results update automatically.
        </Flash>
      )}
      {status.data?.status === 'FAILED' && (
        <Flash variant="danger" className="mb-4" title="The last indexing run failed">
          See{' '}
          <Link to="status" className="link">
            index status
          </Link>{' '}
          for details.
        </Flash>
      )}
      <FilterBar f={f} set={set} />
      {list.isPending ? (
        <SkeletonRows rows={6} />
      ) : list.error ? (
        <ErrorState error={list.error} />
      ) : list.items.length === 0 ? (
        <Box>
          <Blankslate
            icon={ShieldCheckIcon}
            title={Object.values(f).some(Boolean) ? 'No rules match these filters' : 'No rules indexed yet'}
          >
            Push <code className="font-mono">sep.detection/v1</code> or Sigma YAML files to the default
            branch.
          </Blankslate>
        </Box>
      ) : (
        <Box
          header={
            <span className="font-semibold">
              {list.items.length}
              {list.hasNextPage ? '+' : ''} rules
            </span>
          }
        >
          {list.items.map((rule) => (
            <RuleRow key={rule.id} rule={rule} to={rule.id} />
          ))}
        </Box>
      )}
      <LoadMore {...list.loadMore} />
    </div>
  );
}

export function RuleDetailPage() {
  const { repository, t, r } = useRepo();
  const { ruleId = '' } = useParams();
  const { api } = useAuth();
  const navigate = useNavigate();
  const rule = useQuery({ queryKey: ['rule', r, ruleId], queryFn: () => api.getRule(t, r, ruleId) });
  if (rule.isPending) return <PageSpinner />;
  if (rule.error)
    return (
      <div className="container-app py-6">
        <ErrorState error={rule.error} />
      </div>
    );
  const d = rule.data;
  const owner = repository.owner;
  return (
    <div className="container-app py-6">
      <Breadcrumbs items={[{ label: 'Rules', to: `/${repository.fullName}/rules` }, { label: d.name }]} />
      <div className="mt-4 flex flex-wrap items-start gap-3 border-b border-default pb-4">
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-semibold">{d.name}</h1>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <SeverityLabel severity={d.severity} />
            <ValidationLabel status={d.validationStatus} />
            {d.status && <Label>{d.status.toLowerCase()}</Label>}
            <Label>{d.format === 'SIGMA' ? 'Sigma' : 'sep.detection/v1'}</Label>
            <span className="text-sm text-muted">
              <span className="font-mono">{d.path}</span> · <GitCommitIcon size={12} />{' '}
              {shortSha(d.currentCommitSha)} · updated <RelativeTime iso={d.updatedAt} />
            </span>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <ButtonLink to="versions" leadingIcon={HistoryIcon}>
            History
          </ButtonLink>
          <Button
            leadingIcon={SyncIcon}
            onClick={() => navigate(`/${owner}/conversions/new?repositoryId=${r}&ruleId=${d.id}`)}
          >
            Convert
          </Button>
          <Button
            variant="primary"
            leadingIcon={RocketIcon}
            disabled={d.validationStatus === 'INVALID'}
            onClick={() => navigate(`/${owner}/deployments/new?repositoryId=${r}&ruleId=${d.id}`)}
          >
            Deploy
          </Button>
        </div>
      </div>
      <div className="mt-6 grid gap-8 lg:grid-cols-[1fr_320px]">
        <div className="min-w-0 space-y-6">
          {d.description && <p className="text-[15px]">{d.description}</p>}
          <section>
            <h2 className="mb-2 font-semibold">
              Query <span className="font-normal text-muted">· {d.dialect ?? d.queryLanguage}</span>
            </h2>
            <CodeBlock code={d.queryText} label="Detection query" className="max-h-[480px]" />
          </section>
          <section>
            <h2 className="mb-2 font-semibold">Validation</h2>
            <div className="box p-4">
              <IssueList issues={d.validationIssues} />
            </div>
          </section>
          {d.falsePositives.length > 0 && (
            <section>
              <h2 className="mb-2 font-semibold">Known false positives</h2>
              <ul className="list-disc space-y-1 pl-5">
                {d.falsePositives.map((fp) => (
                  <li key={fp}>{fp}</li>
                ))}
              </ul>
            </section>
          )}
          {d.references.length > 0 && (
            <section>
              <h2 className="mb-2 font-semibold">References</h2>
              <ul className="space-y-1">
                {d.references.map((ref) => (
                  <li key={ref}>
                    {/^https?:\/\//.test(ref) ? (
                      <a
                        href={ref}
                        target="_blank"
                        rel="noopener noreferrer nofollow"
                        className="link break-all"
                      >
                        {ref}
                      </a>
                    ) : (
                      ref
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
        <aside className="space-y-5">
          <Box header={<span className="font-semibold">MITRE ATT&CK</span>}>
            <div className="space-y-3 p-4 text-sm">
              <div>
                <p className="mb-1 text-xs text-muted">Tactics</p>
                <div className="flex flex-wrap gap-1">
                  {d.tactics.length ? (
                    d.tactics.map((x) => <Label key={x}>{x}</Label>)
                  ) : (
                    <span className="text-muted">—</span>
                  )}
                </div>
              </div>
              <div>
                <p className="mb-1 text-xs text-muted">Techniques</p>
                <div className="flex flex-wrap gap-1">
                  {d.techniques.length ? (
                    d.techniques.map((x) => (
                      <a
                        key={x}
                        href={`https://attack.mitre.org/techniques/${x.replace('.', '/')}/`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex"
                      >
                        <Label tone="brand">{x}</Label>
                      </a>
                    ))
                  ) : (
                    <span className="text-muted">—</span>
                  )}
                </div>
              </div>
            </div>
          </Box>
          <Box header={<span className="font-semibold">Details</span>}>
            <div className="p-4">
              <KeyValue
                items={[
                  {
                    label: 'Rule ID',
                    value: <code className="break-all font-mono text-xs">{d.ruleUid}</code>,
                  },
                  { label: 'Author', value: d.author ?? '—' },
                  { label: 'Category', value: d.category ?? '—' },
                  { label: 'Platforms', value: d.platforms.join(', ') || '—' },
                  { label: 'Telemetry', value: d.telemetry.join(', ') || '—' },
                  { label: 'Data sources', value: d.dataSources.join(', ') || '—' },
                  { label: 'Tags', value: d.tags.join(', ') || '—' },
                  { label: 'Deployment', value: d.deploymentStatus.replace('_', ' ').toLowerCase() },
                ]}
              />
            </div>
          </Box>
        </aside>
      </div>
    </div>
  );
}

export function RuleVersionsPage() {
  const { repository, t, r } = useRepo();
  const { ruleId = '' } = useParams();
  const { api } = useAuth();
  const [open, setOpen] = useState<string | null>(null);
  const rule = useQuery({ queryKey: ['rule', r, ruleId], queryFn: () => api.getRule(t, r, ruleId) });
  const versions = useQuery({
    queryKey: ['rule-versions', r, ruleId],
    queryFn: () => api.getRuleVersions(t, r, ruleId),
  });
  return (
    <div className="container-narrow py-6">
      <Breadcrumbs
        items={[
          { label: 'Rules', to: `/${repository.fullName}/rules` },
          { label: rule.data?.name ?? '…', to: `/${repository.fullName}/rules/${ruleId}` },
          { label: 'History' },
        ]}
      />
      <h1 className="mb-4 mt-4 text-2xl font-semibold">Version history</h1>
      {versions.isPending ? (
        <SkeletonRows />
      ) : versions.error ? (
        <ErrorState error={versions.error} />
      ) : (
        <ol className="relative space-y-4 border-l-2 border-default pl-6">
          {versions.data.map((v, i) => {
            const query = (v.document.query as { text?: string } | undefined)?.text;
            return (
              <li key={v.id} className="relative">
                <span className="absolute -left-[33px] top-1 flex h-4 w-4 items-center justify-center rounded-full border-2 border-default bg-surface" />
                <div className="box p-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <code className="font-mono text-sm">{shortSha(v.commitSha)}</code>
                    {i === 0 && <Label tone="success">Current</Label>}
                    <ValidationLabel status={v.validationStatus} />
                    <span className="text-xs text-muted">
                      <RelativeTime iso={v.createdAt} /> · {v.path}
                    </span>
                    {query && (
                      <button
                        type="button"
                        className="link ml-auto text-sm"
                        onClick={() => setOpen(open === v.id ? null : v.id)}
                      >
                        {open === v.id ? 'Hide query' : 'Show query'}
                      </button>
                    )}
                  </div>
                  {open === v.id && query && <CodeBlock code={query} className="mt-3" />}
                  {v.validationIssues.length > 0 && (
                    <div className="mt-3">
                      <IssueList issues={v.validationIssues} />
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

export function RulesStatusPage() {
  const { repository, t, r, canWrite } = useRepo();
  const { api } = useAuth();
  const qc = useQueryClient();
  const status = useQuery({
    queryKey: ['index-status', r],
    queryFn: () => api.getRuleIndexStatus(t, r),
    refetchInterval: (q) => pollWhile(q.state.data?.status === 'INDEXING', 2500),
  });
  const report = useQuery({
    queryKey: ['validation-report', r],
    queryFn: () => api.getRuleValidationReport(t, r),
  });
  const reindex = useMutation({
    mutationFn: () => api.reindexRules(t, r),
    onSuccess: () => {
      toast.success('Re-indexing started');
      void qc.invalidateQueries({ queryKey: ['index-status', r] });
      void qc.invalidateQueries({ queryKey: ['validation-report', r] });
    },
  });
  const s = status.data;
  return (
    <div className="container-narrow py-6">
      <Breadcrumbs
        items={[{ label: 'Rules', to: `/${repository.fullName}/rules` }, { label: 'Index & validation' }]}
      />
      <div className="mt-4">
        <PageHeader
          title="Index & validation"
          actions={
            canWrite && (
              <Button
                leadingIcon={SyncIcon}
                loading={reindex.isPending}
                disabled={s?.status === 'INDEXING'}
                onClick={() => reindex.mutate()}
              >
                Re-index now
              </Button>
            )
          }
        />
      </div>
      {reindex.error ? <ErrorState error={reindex.error} className="mb-4" /> : null}
      {status.isPending ? (
        <Skeleton className="h-24" />
      ) : status.error ? (
        <ErrorState error={status.error} />
      ) : s ? (
        <div className="mb-6 grid gap-3 sm:grid-cols-4">
          {[
            ['Status', s.status.toLowerCase()],
            ['Rules', String(s.report?.rules ?? 0)],
            ['Files scanned', String(s.report?.candidates ?? 0)],
            ['Indexed', s.indexedAt ? <RelativeTime key="t" iso={s.indexedAt} /> : 'never'],
          ].map(([label, value]) => (
            <div key={label as string} className="box p-4">
              <p className="text-xs text-muted">{label}</p>
              <p className="mt-1 text-lg font-semibold capitalize">{value}</p>
            </div>
          ))}
        </div>
      ) : null}
      {s?.report?.truncated && (
        <Flash variant="warning" className="mb-4">
          The repository exceeds the indexing limits (5,000 files, 256 KiB per file); only part of it was
          indexed.
        </Flash>
      )}
      <h2 className="mb-2 font-semibold">Validation report</h2>
      {report.isPending ? (
        <SkeletonRows />
      ) : report.error ? (
        <ErrorState error={report.error} />
      ) : (
        <Box
          header={
            <span className="text-sm">
              {report.data.summary.files} files ·{' '}
              <span className="text-success">{report.data.summary.valid} valid</span> ·{' '}
              <span className="text-warning">{report.data.summary.warning} warnings</span> ·{' '}
              <span className="text-danger">{report.data.summary.invalid} invalid</span>
            </span>
          }
        >
          {report.data.files.length === 0 ? (
            <Blankslate compact title="No rule files found" />
          ) : (
            report.data.files.map((file) => (
              <details key={file.path} className="box-row">
                <summary className="flex cursor-pointer list-none items-center gap-3">
                  <ValidationLabel status={file.validationStatus} />
                  <span className="min-w-0 flex-1 truncate font-mono text-[13px]">{file.path}</span>
                  <span className="text-xs text-muted">{file.issues.length} issues</span>
                </summary>
                <div className="mt-3 pl-2">
                  <IssueList issues={file.issues} />
                </div>
              </details>
            ))
          )}
        </Box>
      )}
    </div>
  );
}

const SAMPLE_RULE = `schema: sep.detection/v1
id: 00000000-0000-4000-8000-000000000001
name: Encoded PowerShell command
description: PowerShell started with an encoded command line
author: SOC
severity: high
status: experimental
query:
  language: kql
  dialect: microsoft-sentinel:kql
  text: |
    DeviceProcessEvents
    | where FileName =~ "powershell.exe" and ProcessCommandLine contains "-enc"
mitre:
  techniques: [T1059.001]
`;

export function RuleValidatorPage() {
  const { repository, t, r } = useRepo();
  const { api } = useAuth();
  const [content, setContent] = useState(SAMPLE_RULE);
  const validate = useMutation({ mutationFn: () => api.validateRuleYaml(t, r, content) });
  return (
    <div className="container-app py-6">
      <Breadcrumbs
        items={[{ label: 'Rules', to: `/${repository.fullName}/rules` }, { label: 'Validate a rule' }]}
      />
      <div className="mt-4">
        <PageHeader
          title="Validate a rule"
          description="Paste a sep.detection/v1 or Sigma YAML document. Nothing is saved; this runs the same checks as indexing."
        />
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-3">
          <Textarea
            value={content}
            onChange={(e) => setContent(e.target.value)}
            rows={24}
            className="font-mono text-[12.5px]"
            aria-label="Rule YAML"
            spellCheck={false}
          />
          <Button
            variant="primary"
            leadingIcon={ShieldCheckIcon}
            loading={validate.isPending}
            disabled={!content.trim()}
            onClick={() => validate.mutate()}
          >
            Validate
          </Button>
        </div>
        <div>
          {validate.error ? (
            <ErrorState error={validate.error} />
          ) : validate.data ? (
            <Box
              header={
                <div className="flex items-center gap-2">
                  <ValidationLabel status={validate.data.validationStatus} />
                  <span className="text-muted">{validate.data.kind}</span>
                </div>
              }
            >
              <div className="space-y-4 p-4">
                <IssueList issues={validate.data.issues} />
                {validate.data.rule && (
                  <CodeBlock
                    code={JSON.stringify(validate.data.rule, null, 2)}
                    label="Parsed rule"
                    className="max-h-[420px]"
                  />
                )}
              </div>
            </Box>
          ) : (
            <Box>
              <Blankslate icon={ShieldCheckIcon} title="Results appear here" compact>
                Schema, MITRE ATT&CK mapping and query syntax are checked.
              </Blankslate>
            </Box>
          )}
        </div>
      </div>
    </div>
  );
}

/* ------------------------------ Search & coverage -------------------------- */

function SearchResults({ list }: { list: ReturnType<typeof useCursorList<RuleSearchItemDto>> }) {
  if (list.isPending) return <SkeletonRows rows={6} />;
  if (list.error) return <ErrorState error={list.error} />;
  if (list.items.length === 0)
    return (
      <Box>
        <Blankslate icon={SearchIcon} title="No rules found">
          Try another search term or fewer filters.
        </Blankslate>
      </Box>
    );
  return (
    <>
      <Box
        header={
          <span className="font-semibold">
            {list.items.length}
            {list.hasNextPage ? '+' : ''} results
          </span>
        }
      >
        {list.items.map((rule) => (
          <RuleRow
            key={rule.id}
            rule={rule}
            to={`/${rule.repository.fullName}/rules/${rule.id}`}
            repoName={rule.repository.fullName}
          />
        ))}
      </Box>
      <LoadMore {...list.loadMore} />
    </>
  );
}

export function WorkspaceRuleSearchPage() {
  const ws = useWs();
  const { api } = useAuth();
  const [f, set] = useFilters();
  const list = useCursorList(['rule-search', ws.t, f], (cursor) =>
    api.searchTenantRules(ws.t, { limit: 50, cursor, ...toQuery(f) }),
  );
  return (
    <div className="container-app py-6">
      <PageHeader
        title="Rules"
        description={`Search detections across all repositories of ${ws.tenant.name}.`}
        actions={
          <ButtonLink to="../coverage" relative="path">
            ATT&CK coverage
          </ButtonLink>
        }
      />
      <FilterBar f={f} set={set} />
      <SearchResults list={list} />
    </div>
  );
}

export function PublicRuleSearchPage() {
  const { api } = useAuth();
  const [f, set] = useFilters();
  const list = useCursorList(['public-rule-search', f], (cursor) =>
    api.searchPublicRules({ limit: 50, cursor, ...toQuery(f) }),
  );
  return (
    <RequireAuth>
      <AppFrame header={<AppHeader context="Public rules" />}>
        <div className="container-app py-6">
          <PageHeader
            title={
              <span className="inline-flex items-center gap-2">
                <GlobeIcon size={24} /> Public rules
              </span>
            }
            description="Detections shared in public repositories across the platform."
          />
          <div className="mb-5">
            <SearchTabs />
          </div>
          <FilterBar f={f} set={set} />
          <SearchResults list={list} />
        </div>
      </AppFrame>
    </RequireAuth>
  );
}

function heat(rules: number, max: number) {
  if (rules === 0) return 'var(--bg-subtle)';
  const pct = Math.min(1, rules / Math.max(max, 1));
  return `color-mix(in srgb, var(--brand) ${Math.round(25 + pct * 75)}%, var(--bg-surface))`;
}

export function CoveragePage() {
  const ws = useWs();
  const { api } = useAuth();
  const navigate = useNavigate();
  const [repositoryId, setRepositoryId] = useState('');
  const [onlyCovered, setOnlyCovered] = useState(false);
  const repos = useQuery({
    queryKey: ['repos', ws.o, 'all'],
    queryFn: () => api.listRepositories(ws.t, ws.o, { limit: 100 }),
  });
  const matrix = useQuery({
    queryKey: ['coverage', ws.t, repositoryId],
    queryFn: () => api.getCoverageMatrix(ws.t, repositoryId || undefined),
  });
  const max = useMemo(
    () =>
      Math.max(
        1,
        ...(matrix.data?.tactics.flatMap((t) => t.techniques.map((x) => x.rules + x.subTechniqueRules)) ?? [
          1,
        ]),
      ),
    [matrix.data],
  );
  const covered = matrix.data?.tactics.reduce((a, t) => a + t.covered, 0) ?? 0;
  const total = matrix.data?.tactics.reduce((a, t) => a + t.total, 0) ?? 0;
  return (
    <div className="mx-auto w-full max-w-[1600px] px-4 py-6 md:px-6">
      <PageHeader
        title="MITRE ATT&CK coverage"
        description={
          matrix.data
            ? `${matrix.data.totalRules} rules · ${covered} of ${total} technique slots covered · ATT&CK ${matrix.data.catalogVersion}`
            : 'Which techniques your detections cover'
        }
        actions={
          <>
            <Select
              className="w-auto"
              value={repositoryId}
              onChange={(e) => setRepositoryId(e.target.value)}
              aria-label="Repository"
            >
              <option value="">All repositories</option>
              {(repos.data?.items ?? []).map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </Select>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="accent-[var(--brand)]"
                checked={onlyCovered}
                onChange={(e) => setOnlyCovered(e.target.checked)}
              />{' '}
              Covered only
            </label>
          </>
        }
      />
      <div className="mb-4 flex items-center gap-2 text-xs text-muted">
        <span>Fewer rules</span>
        {[0, 0.2, 0.5, 0.8, 1].map((p) => (
          <span
            key={p}
            className="h-3 w-6 rounded-sm"
            style={{ background: p === 0 ? 'var(--bg-subtle)' : heat(p * max, max) }}
          />
        ))}
        <span>More rules</span>
      </div>
      {matrix.isPending ? (
        <Skeleton className="h-96" />
      ) : matrix.error ? (
        <ErrorState error={matrix.error} />
      ) : (
        <div className="overflow-x-auto pb-4">
          <div className="flex min-w-max gap-2">
            {matrix.data.tactics.map((tac) => (
              <div key={tac.id} className="w-[168px] shrink-0">
                <div className="mb-2 rounded-md bg-subtle p-2">
                  <p className="text-sm font-semibold leading-tight">{tac.name}</p>
                  <p className="text-xs text-muted">
                    {tac.covered}/{tac.total} covered
                  </p>
                </div>
                <div className="space-y-1">
                  {tac.techniques
                    .filter((x) => !onlyCovered || x.rules + x.subTechniqueRules > 0)
                    .map((x) => {
                      const n = x.rules + x.subTechniqueRules;
                      return (
                        <button
                          key={x.id}
                          type="button"
                          title={`${x.id} ${x.name}: ${x.rules} rules${x.subTechniqueRules ? ` (+${x.subTechniqueRules} via sub-techniques)` : ''}`}
                          onClick={() =>
                            n > 0 && navigate(`/${ws.organization.slug}/rules?technique=${x.id}`)
                          }
                          className={clsx(
                            'block w-full rounded px-2 py-1 text-left text-[11px] leading-tight',
                            n > 0
                              ? 'cursor-pointer text-fg hover:ring-2 hover:ring-brand'
                              : 'cursor-default text-muted',
                          )}
                          style={{ background: heat(n, max) }}
                        >
                          <span className="font-mono">{x.id}</span> {x.name}
                          {n > 0 && <span className="float-right font-semibold">{n}</span>}
                        </button>
                      );
                    })}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
