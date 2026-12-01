import {
  AlertIcon,
  ArrowRightIcon,
  CheckCircleFillIcon,
  PlusIcon,
  ShieldCheckIcon,
  SyncIcon,
  TableIcon,
  TrashIcon,
  XCircleFillIcon,
} from '@primer/octicons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { Button, ButtonLink } from '@/components/ui/Button';
import { Box, CodeBlock, KeyValue, Label, RelativeTime } from '@/components/ui/Display';
import {
  Blankslate,
  CopyButton,
  ErrorState,
  Flash,
  PageSpinner,
  SkeletonRows,
} from '@/components/ui/Feedback';
import { Field, Input, Select, Textarea } from '@/components/ui/Form';
import { Breadcrumbs, LoadMore, PageHeader } from '@/components/ui/Navigation';
import { ConfirmDialog } from '@/components/ui/Overlay';
import { pollWhile } from '@/lib/query';
import type { ConversionDto, FieldEntryDto, FieldMappingSetDto } from '@/lib/api/types';
import { useAuth } from '@/lib/auth/AuthProvider';
import { useCursorList } from '@/lib/useCursorList';
import { useWs } from '@/lib/workspace';
import { ConversionStatusLabel, isConversionFinal } from './status';

/** Queries that map to a built-in data source (edr.process) in every dialect. */
const EXAMPLES: Record<string, string> = {
  'cortex-xsiam:xql':
    'dataset = xdr_data\n| filter event_type = ENUM.PROCESS and event_sub_type = ENUM.PROCESS_START\n| filter action_process_image_name = "powershell.exe"',
  'splunk:spl': 'tag=process tag=report process_name="powershell.exe"',
  'microsoft-sentinel:kql':
    'DeviceProcessEvents\n| where FileName =~ "powershell.exe" and ProcessCommandLine contains "-enc"',
};

const MODE_TEXT: Record<string, string> = {
  strict: 'Deterministic only — fails instead of guessing on unsupported constructs.',
  assisted: 'Deterministic first; an AI fallback may propose a query, always marked for review.',
  best_effort: 'Approximates where needed and lists every lossy step for review.',
};

/** What the user can do about common converter refusals (strict by design). */
const ERROR_HINTS: Record<string, string> = {
  'strict.case_sensitivity_unknown':
    'Choose the XQL string comparison setting on the conversion form, or add a "config case_sensitive = false" stage to the query.',
  'mapping.source_unmapped':
    'The built-in profile knows EDR process, network, file, registry and image-load events (xdr_data / Defender Device*Events / Splunk CIM and Sysmon) and Windows Security events (microsoft_windows_raw / SecurityEvent / WinEventLog). For another source, describe it in a field mapping set — or retry in assisted mode to keep the source and field names for you to adjust.',
  'strict.field_unmapped':
    'The named fields have no exact counterpart on the target platform. Add them to a field mapping set, or retry in assisted mode: the fields keep their names and are listed for review.',
  'strict.lossy_mapping':
    'A field has no exact equivalent on the target platform. Run the conversion in Best effort mode to get an approximation with every lossy step listed, or add an exact mapping in a field mapping set.',
  'strict.unsupported':
    'The query uses a construct the target cannot express exactly. Best effort mode lists the unsupported parts; simplify or rewrite that part manually.',
};

function hintFor(code: string): string | undefined {
  if (ERROR_HINTS[code]) return ERROR_HINTS[code];
  if (code.startsWith('unsupported.'))
    return 'The converter refuses this construct rather than mistranslate it; the marked location in the source shows where. Rewrite that part with a supported equivalent or convert it manually.';
  return undefined;
}

/** Source query with the failing span highlighted, plus line/column. */
function SourceWithError({ source, span }: { source: string; span?: { start: number; end: number } | null }) {
  if (!span || span.start < 0 || span.end > source.length || span.end < span.start) {
    return <CodeBlock code={source} label="Source query" />;
  }
  const before = source.slice(0, span.start);
  const line = before.split('\n').length;
  const column = span.start - before.lastIndexOf('\n');
  return (
    <div className="space-y-2">
      <pre
        aria-label="Source query"
        className="overflow-x-auto rounded-md border border-default bg-inset p-3 font-mono text-[12.5px] leading-relaxed"
      >
        <code>
          {before}
          <mark className="rounded-sm bg-danger/25 px-0.5 text-fg underline decoration-danger decoration-wavy">
            {source.slice(span.start, Math.max(span.end, span.start + 1))}
          </mark>
          {source.slice(Math.max(span.end, span.start + 1))}
        </code>
      </pre>
      <p className="text-xs text-danger">
        Problem at line {line}, column {column}.
      </p>
    </div>
  );
}

const text = (v: unknown) =>
  typeof v === 'string' ? v : ((v as { message?: string })?.message ?? JSON.stringify(v));

function useDialects() {
  const { api } = useAuth();
  return useQuery({
    queryKey: ['dialects'],
    queryFn: () => api.getConversionDialects(),
    staleTime: Infinity,
  });
}

export function ConversionsPage() {
  const ws = useWs();
  const { api } = useAuth();
  const [status, setStatus] = useState('');
  const list = useCursorList(
    ['conversions', ws.o, status],
    (cursor) => api.listConversions(ws.t, ws.o, { limit: 30, cursor, status: status || undefined }),
    {
      refetchInterval: 5000,
    },
  );
  return (
    <div className="container-app py-6">
      <PageHeader
        title="Conversions"
        description="Translate queries between Cortex XQL, Splunk SPL and Microsoft KQL."
        actions={
          <>
            <ButtonLink to="../field-mappings" relative="path" leadingIcon={TableIcon}>
              Field mappings
            </ButtonLink>
            <ButtonLink to="new" variant="primary" leadingIcon={SyncIcon}>
              New conversion
            </ButtonLink>
          </>
        }
      />
      <div className="mb-4">
        <Select
          className="w-auto"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          aria-label="Status"
        >
          <option value="">All statuses</option>
          {['QUEUED', 'RUNNING', 'SUCCEEDED', 'SUCCEEDED_WITH_WARNINGS', 'FAILED'].map((s) => (
            <option key={s} value={s}>
              {s.replaceAll('_', ' ').toLowerCase()}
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
            icon={SyncIcon}
            title="No conversions yet"
            action={
              <ButtonLink to="new" variant="primary">
                Convert a query
              </ButtonLink>
            }
          >
            Paste a query or pick a stored rule and choose the target platform.
          </Blankslate>
        </Box>
      ) : (
        <Box>
          {list.items.map((c) => (
            <Link key={c.id} to={c.id} className="box-row flex items-center gap-3 hover:bg-subtle/60">
              <SyncIcon size={16} className="text-muted" />
              <div className="min-w-0 flex-1">
                <p className="truncate font-mono text-[13px]">
                  {c.source.type === 'rule' ? 'Stored rule' : c.sourceQuery.split('\n')[0]}
                </p>
                <p className="text-xs text-muted">
                  {c.sourceDialect} <ArrowRightIcon size={12} /> {c.targetDialect} · {c.mode} ·{' '}
                  <RelativeTime iso={c.createdAt} />
                </p>
              </div>
              {c.result?.reviewRequired && c.result.query && <Label tone="warning">Review required</Label>}
              <ConversionStatusLabel status={c.status} />
            </Link>
          ))}
        </Box>
      )}
      <LoadMore {...list.loadMore} />
    </div>
  );
}

export function NewConversionPage() {
  const ws = useWs();
  const { api } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const ruleRef =
    params.get('ruleId') && params.get('repositoryId')
      ? { repositoryId: params.get('repositoryId')!, ruleId: params.get('ruleId')! }
      : null;
  const dialects = useDialects();
  const mappings = useQuery({
    queryKey: ['field-mappings', ws.o],
    queryFn: () => api.listFieldMappings(ws.t, ws.o, { limit: 100 }),
  });
  const rule = useQuery({
    queryKey: ['rule', ruleRef?.repositoryId, ruleRef?.ruleId],
    queryFn: () => api.getRule(ws.t, ruleRef!.repositoryId, ruleRef!.ruleId),
    enabled: !!ruleRef,
  });
  const sources = dialects.data?.dialects.filter((d) => d.source) ?? [];
  const targets = dialects.data?.dialects.filter((d) => d.target) ?? [];
  const [source, setSource] = useState('');
  const [target, setTarget] = useState('');
  const [mode, setMode] = useState('strict');
  const [mappingId, setMappingId] = useState('');
  const [query, setQuery] = useState('');
  // XQL string comparisons depend on the tenant's case-sensitivity setting; strict
  // mode refuses to guess, so the user states it (XSIAM default: case-insensitive).
  const [xqlCaseSensitive, setXqlCaseSensitive] = useState(false);
  const effSource = source || sources[0]?.id || '';
  const sourceDialectId = ruleRef ? (rule.data?.dialect ?? rule.data?.queryLanguage ?? '') : effSource;
  const sourceIsXql = /(^|:)xql$/.test(sourceDialectId);
  const effTarget =
    target || targets.find((d) => d.id !== (ruleRef ? rule.data?.dialect : effSource))?.id || '';
  const check = useMutation({
    mutationFn: () =>
      api.validateQuerySyntax(ws.t, ws.o, {
        dialect: effSource,
        query,
        ...(sourceIsXql ? { options: { xqlCaseSensitive } } : {}),
      }),
  });
  const create = useMutation({
    mutationFn: () =>
      api.createConversion(
        ws.t,
        ws.o,
        ruleRef
          ? {
              targetDialect: effTarget,
              rule: ruleRef,
              mode,
              fieldMappingSetId: mappingId || undefined,
              ...(sourceIsXql ? { options: { xqlCaseSensitive } } : {}),
            }
          : {
              sourceDialect: effSource,
              targetDialect: effTarget,
              query,
              mode,
              fieldMappingSetId: mappingId || undefined,
              ...(sourceIsXql ? { options: { xqlCaseSensitive } } : {}),
            },
        crypto.randomUUID(),
      ),
    onSuccess: (c) => navigate(`../${c.id}`, { relative: 'path' }),
  });
  if (dialects.isPending) return <PageSpinner />;
  return (
    <div className="container-app py-6">
      <PageHeader
        title="New conversion"
        description="Results are never executed automatically. AI-assisted output is always marked for review."
      />
      <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
        <div className="min-w-0 space-y-4">
          <div className="box flex flex-wrap items-end gap-3 p-4">
            {ruleRef ? (
              <Field label="Source" className="min-w-[220px] flex-1">
                <Input
                  value={
                    rule.data
                      ? `${rule.data.name} (${rule.data.dialect ?? rule.data.queryLanguage})`
                      : 'Loading rule…'
                  }
                  disabled
                />
              </Field>
            ) : (
              <Field label="From" className="min-w-[200px] flex-1">
                <Select value={effSource} onChange={(e) => setSource(e.target.value)}>
                  {sources.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            <ArrowRightIcon size={20} className="mb-1.5 text-muted" />
            <Field label="To" className="min-w-[200px] flex-1">
              <Select value={effTarget} onChange={(e) => setTarget(e.target.value)}>
                {targets.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          {ruleRef ? (
            rule.data ? (
              <CodeBlock code={rule.data.queryText} label="Rule query" />
            ) : rule.error ? (
              <ErrorState error={rule.error} />
            ) : null
          ) : (
            <div className="space-y-2">
              {EXAMPLES[effSource] && (
                <p className="text-xs text-muted">
                  Example:{' '}
                  <button type="button" className="link" onClick={() => setQuery(EXAMPLES[effSource]!)}>
                    insert a {effSource.split(':')[1]?.toUpperCase()} process-creation query
                  </button>
                </p>
              )}
              <Textarea
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                rows={14}
                className="font-mono text-[13px]"
                placeholder="Paste the source query…"
                aria-label="Source query"
                spellCheck={false}
              />
              <div className="flex items-center gap-3">
                <Button
                  size="sm"
                  leadingIcon={ShieldCheckIcon}
                  loading={check.isPending}
                  disabled={!query.trim()}
                  onClick={() => check.mutate()}
                >
                  Check syntax
                </Button>
                {check.data &&
                  (check.data.valid ? (
                    <span className="flex items-center gap-1 text-sm text-success">
                      <CheckCircleFillIcon size={16} /> Valid {check.data.dialect}
                    </span>
                  ) : (
                    <span className="flex items-center gap-1 text-sm text-danger">
                      <XCircleFillIcon size={16} /> {check.data.diagnostics.length} problem(s)
                    </span>
                  ))}
              </div>
              {check.data && !check.data.valid && (
                <ul className="space-y-1 text-sm text-danger">
                  {check.data.diagnostics.map((d, i) => (
                    <li key={i}>
                      {d.line ? `Line ${d.line}${d.column ? `:${d.column}` : ''}: ` : ''}
                      {d.message}
                    </li>
                  ))}
                </ul>
              )}
              {check.error ? <ErrorState error={check.error} /> : null}
            </div>
          )}
          {create.error ? <ErrorState error={create.error} /> : null}
          <div className="flex justify-end">
            <Button
              variant="primary"
              leadingIcon={SyncIcon}
              loading={create.isPending}
              disabled={(!ruleRef && !query.trim()) || !effTarget}
              onClick={() => create.mutate()}
            >
              Convert
            </Button>
          </div>
        </div>
        <aside className="space-y-4">
          <Box header={<span className="font-semibold">Mode</span>}>
            <div className="space-y-3 p-4">
              {(dialects.data?.modes ?? ['strict']).map((m) => (
                <label key={m} className="flex cursor-pointer gap-2">
                  <input
                    type="radio"
                    name="mode"
                    className="mt-1 accent-[var(--brand)]"
                    checked={mode === m}
                    onChange={() => setMode(m)}
                  />
                  <span>
                    <span className="font-semibold capitalize">{m.replace('_', ' ')}</span>
                    <span className="block text-xs text-muted">{MODE_TEXT[m] ?? ''}</span>
                  </span>
                </label>
              ))}
            </div>
          </Box>
          {sourceIsXql && (
            <Box header={<span className="font-semibold">XQL string comparison</span>}>
              <div className="space-y-2 p-4">
                <Select
                  value={xqlCaseSensitive ? 'true' : 'false'}
                  onChange={(e) => setXqlCaseSensitive(e.target.value === 'true')}
                  aria-label="XQL case sensitivity"
                >
                  <option value="false">Case-insensitive (XSIAM default)</option>
                  <option value="true">Case-sensitive</option>
                </Select>
                <p className="text-xs text-muted">
                  Match your Cortex tenant&apos;s setting. A{' '}
                  <code className="font-mono">config case_sensitive</code> stage in the query takes
                  precedence.
                </p>
              </div>
            </Box>
          )}
          <Box header={<span className="font-semibold">Field mappings</span>}>
            <div className="space-y-2 p-4">
              <Select
                value={mappingId}
                onChange={(e) => setMappingId(e.target.value)}
                aria-label="Field mapping set"
              >
                <option value="">Built-in mappings</option>
                {(mappings.data?.items ?? []).map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </Select>
              <Link to="../../field-mappings" relative="path" className="link text-xs">
                Manage field mapping sets
              </Link>
            </div>
          </Box>
        </aside>
      </div>
    </div>
  );
}

/** Strict refusals that a less strict mode can still convert (with every difference listed). */
function retryModes(c: ConversionDto): { mode: string; label: string }[] {
  const code = c.result?.error?.code ?? '';
  if (c.mode === 'strict' && (code.startsWith('strict.') || code === 'mapping.source_unmapped')) {
    return [
      { mode: 'assisted', label: 'Retry in assisted mode' },
      { mode: 'best_effort', label: 'Retry in best effort mode' },
    ];
  }
  if (c.mode !== 'best_effort' && code.startsWith('unsupported.semantics.')) {
    return [{ mode: 'best_effort', label: 'Retry in best effort mode' }];
  }
  return [];
}

function RetryInMode({ c }: { c: ConversionDto }) {
  const { api } = useAuth();
  const ws = useWs();
  const navigate = useNavigate();
  const retry = useMutation({
    mutationFn: (mode: string) =>
      api.createConversion(
        ws.t,
        ws.o,
        {
          ...(c.source.type === 'rule' && c.source.repositoryId && c.source.ruleId
            ? { rule: { repositoryId: c.source.repositoryId, ruleId: c.source.ruleId } }
            : { sourceDialect: c.sourceDialect, query: c.sourceQuery }),
          targetDialect: c.targetDialect,
          mode,
          fieldMappingSetId: c.fieldMappingSetId ?? undefined,
          ...(c.options.xqlCaseSensitive !== null
            ? { options: { xqlCaseSensitive: c.options.xqlCaseSensitive } }
            : {}),
        },
        crypto.randomUUID(),
      ),
    onSuccess: (n) => navigate(`../${n.id}`, { relative: 'path' }),
  });
  const modes = retryModes(c);
  if (modes.length === 0) return null;
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      {modes.map((m) => (
        <Button
          key={m.mode}
          size="sm"
          loading={retry.isPending && retry.variables === m.mode}
          disabled={retry.isPending}
          onClick={() => retry.mutate(m.mode)}
        >
          {m.label}
        </Button>
      ))}
      <span className="text-xs text-muted">
        Every approximation and kept field name is listed in the result.
      </span>
      {retry.error && <ErrorState error={retry.error} />}
    </div>
  );
}

function ResultPanel({ c }: { c: ConversionDto }) {
  const r = c.result;
  if (!r) return null;
  return (
    <div className="space-y-5">
      {/* Only a produced query can be reviewed; failures show the error instead. */}
      {r.reviewRequired && r.query && (
        <Flash variant="warning" title="Review required">
          {r.method.includes('ai')
            ? 'Part of this query was proposed by the AI fallback.'
            : 'The conversion includes approximations.'}{' '}
          Verify it before using it in production.
        </Flash>
      )}
      {r.error && (
        <Flash variant="danger" title={r.error.code}>
          {r.error.message}
          {hintFor(r.error.code) && (
            <p className="mt-2 text-sm">
              <strong>What to do:</strong> {hintFor(r.error.code)}
            </p>
          )}
          <RetryInMode c={c} />
        </Flash>
      )}
      {r.query && (
        <section>
          <div className="mb-2 flex items-center gap-2">
            <h2 className="font-semibold">Result</h2>
            <Label>{c.targetDialect}</Label>
            <Label tone={r.method === 'deterministic' ? 'success' : 'warning'}>{r.method}</Label>
            {r.validation.targetSyntaxValid !== null && (
              <Label tone={r.validation.targetSyntaxValid ? 'success' : 'danger'}>
                {r.validation.targetSyntaxValid ? 'Syntax valid' : 'Syntax invalid'}
              </Label>
            )}
            <CopyButton value={r.query} label="Copy result" className="ml-auto" />
          </div>
          <CodeBlock code={r.query} label="Converted query" />
        </section>
      )}
      {[
        { title: 'Warnings', items: r.warnings, icon: AlertIcon, cls: 'text-warning' },
        { title: 'Unsupported constructs', items: r.unsupported, icon: XCircleFillIcon, cls: 'text-danger' },
        { title: 'Semantic differences', items: r.semanticDifferences, icon: AlertIcon, cls: 'text-warning' },
        { title: 'Diagnostics', items: r.validation.diagnostics, icon: AlertIcon, cls: 'text-muted' },
      ]
        .filter((s) => s.items.length > 0)
        .map(({ title, items, icon: I, cls }) => (
          <section key={title}>
            <h3 className="mb-2 font-semibold">{title}</h3>
            <ul className="box divide-y divide-default">
              {items.map((item, i) => (
                <li key={i} className="flex gap-2 px-4 py-2 text-sm">
                  <I size={16} className={`mt-0.5 shrink-0 ${cls}`} /> {text(item)}
                </li>
              ))}
            </ul>
          </section>
        ))}
      {r.fieldMappings.length > 0 && (
        <section>
          <h3 className="mb-2 font-semibold">Field mappings applied</h3>
          <div className="box overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-subtle text-left text-xs text-muted">
                <tr>
                  <th className="px-4 py-2">Source field</th>
                  <th className="px-4 py-2">Canonical</th>
                  <th className="px-4 py-2">Target field</th>
                  <th className="px-4 py-2">Status</th>
                </tr>
              </thead>
              <tbody>
                {r.fieldMappings.map((m, i) => (
                  <tr key={i} className="border-t border-default">
                    <td className="px-4 py-2 font-mono">{m.sourceField}</td>
                    <td className="px-4 py-2 font-mono text-muted">{m.canonicalField ?? '—'}</td>
                    <td className="px-4 py-2 font-mono">{m.targetField ?? '—'}</td>
                    <td className="px-4 py-2">
                      <Label tone={m.status === 'mapped' ? 'success' : 'warning'}>{m.status}</Label>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}

export function ConversionDetailPage() {
  const ws = useWs();
  const { conversionId = '' } = useParams();
  const { api } = useAuth();
  const conv = useQuery({
    queryKey: ['conversion', conversionId],
    queryFn: () => api.getConversion(ws.t, ws.o, conversionId),
    refetchInterval: (q) => pollWhile(!!q.state.data && !isConversionFinal(q.state.data.status), 1500),
  });
  if (conv.isPending) return <PageSpinner />;
  if (conv.error)
    return (
      <div className="container-app py-6">
        <ErrorState error={conv.error} />
      </div>
    );
  const c = conv.data;
  return (
    <div className="container-app py-6">
      <Breadcrumbs
        items={[
          { label: 'Conversions', to: `/${ws.organization.slug}/conversions` },
          { label: c.id.slice(0, 8) },
        ]}
      />
      <div className="mt-4 flex flex-wrap items-center gap-3 border-b border-default pb-4">
        <h1 className="text-2xl font-semibold">
          {c.sourceDialect} <ArrowRightIcon size={20} className="text-muted" /> {c.targetDialect}
        </h1>
        <ConversionStatusLabel status={c.status} />
        <ButtonLink
          to={`/${ws.organization.slug}/conversions/new`}
          className="ml-auto"
          leadingIcon={PlusIcon}
        >
          New conversion
        </ButtonLink>
      </div>
      <div className="mt-6 grid gap-8 lg:grid-cols-2">
        <section className="min-w-0">
          <h2 className="mb-2 font-semibold">
            Source{' '}
            <span className="font-normal text-muted">
              · {c.source.type === 'rule' ? 'stored rule' : c.sourceDialect}
            </span>
          </h2>
          <SourceWithError source={c.sourceQuery} span={c.result?.error?.span} />
          <div className="mt-5 box p-4">
            <KeyValue
              items={[
                { label: 'Mode', value: c.mode },
                {
                  label: 'Engine',
                  value: c.result
                    ? `${c.result.engineVersion} · ${c.result.profile.name} ${c.result.profile.version}`
                    : '—',
                },
                { label: 'Requested', value: <RelativeTime iso={c.createdAt} /> },
                { label: 'Completed', value: <RelativeTime iso={c.completedAt} /> },
                ...(c.errorCode
                  ? [{ label: 'Error', value: <code className="font-mono text-danger">{c.errorCode}</code> }]
                  : []),
              ]}
            />
          </div>
        </section>
        <section className="min-w-0">
          {!isConversionFinal(c.status) ? (
            <Box>
              <Blankslate icon={SyncIcon} title="Converting…" compact>
                This page updates automatically.
              </Blankslate>
            </Box>
          ) : c.result ? (
            <ResultPanel c={c} />
          ) : (
            <Flash variant="danger" title="Conversion failed">
              {c.errorCode ?? 'No result was produced.'}
            </Flash>
          )}
        </section>
      </div>
    </div>
  );
}

/* ------------------------------- Field mappings ---------------------------- */

export function FieldMappingsPage() {
  const ws = useWs();
  const { api } = useAuth();
  const list = useCursorList(['field-mappings', ws.o, 'list'], (cursor) =>
    api.listFieldMappings(ws.t, ws.o, { limit: 50, cursor }),
  );
  return (
    <div className="container-narrow py-6">
      <PageHeader
        title="Field mapping sets"
        description="Map your environment’s field names to the canonical schema used by the converter."
        actions={
          ws.can('field_mapping.manage') && (
            <ButtonLink to="new" variant="primary" leadingIcon={PlusIcon}>
              New set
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
          <Blankslate icon={TableIcon} title="No custom mapping sets">
            Built-in mappings are used until you add your own.
          </Blankslate>
        </Box>
      ) : (
        <Box>
          {list.items.map((m) => (
            <Link key={m.id} to={m.id} className="box-row flex items-center gap-3 hover:bg-subtle">
              <TableIcon size={16} className="text-muted" />
              <div className="min-w-0 flex-1">
                <p className="font-semibold">{m.name}</p>
                <p className="text-xs text-muted">
                  {m.fields.length} fields · {m.sources.length} sources · v{m.version} · updated{' '}
                  <RelativeTime iso={m.updatedAt} />
                </p>
              </div>
            </Link>
          ))}
        </Box>
      )}
      <LoadMore {...list.loadMore} />
    </div>
  );
}

const emptyField = (): FieldEntryDto => ({ dialect: 'splunk:spl', source: '', canonical: '', native: '' });

export function FieldMappingEditorPage() {
  const ws = useWs();
  const { mappingId = 'new' } = useParams();
  const isNew = mappingId === 'new';
  const { api } = useAuth();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const dialects = useDialects();
  const existing = useQuery({
    queryKey: ['field-mapping', mappingId],
    queryFn: () => api.getFieldMapping(ws.t, ws.o, mappingId),
    enabled: !isNew,
  });
  const [draft, setDraft] = useState<{
    name: string;
    description: string;
    fields: FieldEntryDto[];
    sources: string;
  } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const base: FieldMappingSetDto | undefined = existing.data;
  const state =
    draft ??
    (isNew
      ? { name: '', description: '', fields: [emptyField()], sources: '[]' }
      : base
        ? {
            name: base.name,
            description: base.description ?? '',
            fields: base.fields,
            sources: JSON.stringify(base.sources, null, 2),
          }
        : null);
  const set = (patch: Partial<NonNullable<typeof state>>) => state && setDraft({ ...state, ...patch });
  const save = useMutation({
    mutationFn: () => {
      let sources;
      try {
        sources = JSON.parse(state!.sources);
      } catch {
        throw new Error('Sources must be valid JSON (an array).');
      }
      const body = {
        name: state!.name.trim(),
        description: state!.description.trim() || null,
        fields: state!.fields.filter((f) => f.source.trim()),
        sources,
      };
      return isNew
        ? api.createFieldMapping(ws.t, ws.o, body)
        : api.updateFieldMapping(ws.t, ws.o, mappingId, { ...body, version: base!.version });
    },
    onSuccess: (m) => {
      toast.success('Mapping set saved');
      setDraft(null);
      void qc.invalidateQueries({ queryKey: ['field-mappings', ws.o] });
      void qc.invalidateQueries({ queryKey: ['field-mapping', m.id] });
      if (isNew) navigate(`../${m.id}`, { relative: 'path', replace: true });
    },
  });
  const del = useMutation({
    mutationFn: () => api.deleteFieldMapping(ws.t, ws.o, mappingId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['field-mappings', ws.o] });
      navigate('..', { relative: 'path' });
    },
  });
  if (!isNew && existing.isPending) return <PageSpinner />;
  if (existing.error)
    return (
      <div className="container-narrow py-6">
        <ErrorState error={existing.error} />
      </div>
    );
  if (!state) return null;
  const canEdit = ws.can('field_mapping.manage');
  return (
    <div className="container-app py-6">
      <Breadcrumbs
        items={[
          { label: 'Field mappings', to: `/${ws.organization.slug}/field-mappings` },
          { label: isNew ? 'New set' : state.name },
        ]}
      />
      <div className="mt-4">
        <PageHeader
          title={isNew ? 'New field mapping set' : state.name}
          actions={
            !isNew &&
            canEdit && (
              <Button variant="danger" leadingIcon={TrashIcon} onClick={() => setDeleting(true)}>
                Delete
              </Button>
            )
          }
        />
      </div>
      <div className="space-y-6">
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Name" required>
            <Input value={state.name} onChange={(e) => set({ name: e.target.value })} disabled={!canEdit} />
          </Field>
          <Field label="Description">
            <Input
              value={state.description}
              onChange={(e) => set({ description: e.target.value })}
              disabled={!canEdit}
            />
          </Field>
        </div>
        <section>
          <h2 className="mb-2 font-semibold">Fields</h2>
          <div className="box overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead className="bg-subtle text-left text-xs text-muted">
                <tr>
                  <th className="px-3 py-2">Dialect</th>
                  <th className="px-3 py-2">Source field</th>
                  <th className="px-3 py-2">Canonical field</th>
                  <th className="px-3 py-2">Native field</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {state.fields.map((f, i) => {
                  const update = (patch: Partial<FieldEntryDto>) =>
                    set({ fields: state.fields.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
                  return (
                    <tr key={i} className="border-t border-default">
                      <td className="px-3 py-2">
                        <Select
                          value={f.dialect}
                          onChange={(e) => update({ dialect: e.target.value })}
                          disabled={!canEdit}
                          aria-label="Dialect"
                        >
                          {(dialects.data?.dialects ?? []).map((d) => (
                            <option key={d.id} value={d.id}>
                              {d.name}
                            </option>
                          ))}
                        </Select>
                      </td>
                      <td className="px-3 py-2">
                        <Input
                          value={f.source}
                          onChange={(e) => update({ source: e.target.value })}
                          className="font-mono"
                          disabled={!canEdit}
                          aria-label="Source field"
                        />
                      </td>
                      <td className="px-3 py-2">
                        <Input
                          value={f.canonical}
                          onChange={(e) => update({ canonical: e.target.value })}
                          className="font-mono"
                          disabled={!canEdit}
                          aria-label="Canonical field"
                        />
                      </td>
                      <td className="px-3 py-2">
                        <Input
                          value={f.native}
                          onChange={(e) => update({ native: e.target.value })}
                          className="font-mono"
                          disabled={!canEdit}
                          aria-label="Native field"
                        />
                      </td>
                      <td className="px-2">
                        {canEdit && (
                          <Button
                            size="sm"
                            variant="invisible"
                            leadingIcon={TrashIcon}
                            aria-label="Remove field"
                            onClick={() => set({ fields: state.fields.filter((_, j) => j !== i) })}
                          />
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {canEdit && (
            <Button
              size="sm"
              className="mt-2"
              leadingIcon={PlusIcon}
              onClick={() => set({ fields: [...state.fields, emptyField()] })}
            >
              Add field
            </Button>
          )}
        </section>
        <section>
          <h2 className="mb-1 font-semibold">
            Sources <span className="font-normal text-muted">(advanced)</span>
          </h2>
          <p className="mb-2 text-sm text-muted">
            Logical data sources and their container (dataset, table) with predicates, as JSON.
          </p>
          <Textarea
            value={state.sources}
            onChange={(e) => set({ sources: e.target.value })}
            rows={8}
            className="font-mono text-[12.5px]"
            disabled={!canEdit}
            aria-label="Sources JSON"
            spellCheck={false}
          />
        </section>
        {save.error ? <ErrorState error={save.error} /> : null}
        {canEdit && (
          <div className="flex justify-end gap-2 border-t border-default pt-4">
            <Button
              variant="primary"
              disabled={!state.name.trim()}
              loading={save.isPending}
              onClick={() => save.mutate()}
            >
              {isNew ? 'Create set' : 'Save changes'}
            </Button>
          </div>
        )}
      </div>
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={`Delete ${state.name}?`}
        confirmLabel="Delete"
        danger
        pending={del.isPending}
        error={del.error}
        onConfirm={() => del.mutate()}
      >
        Conversions that used it keep their stored results.
      </ConfirmDialog>
    </div>
  );
}
