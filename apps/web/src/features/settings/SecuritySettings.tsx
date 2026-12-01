import { CreditCardIcon, KeyIcon, LogIcon, PlusIcon, SyncIcon } from '@primer/octicons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { Button } from '@/components/ui/Button';
import { Box, KeyValue, Label, ProgressBar, RelativeTime } from '@/components/ui/Display';
import {
  Blankslate,
  CopyButton,
  ErrorState,
  Flash,
  PageSpinner,
  SkeletonRows,
} from '@/components/ui/Feedback';
import { Checkbox, Field, Input, Select, Textarea } from '@/components/ui/Form';
import { LoadMore, PageHeader, SectionHeader } from '@/components/ui/Navigation';
import { ConfirmDialog, Dialog, SecretDialog } from '@/components/ui/Overlay';
import { config } from '@/config';
import { isStatus } from '@/lib/api/client';
import type { PlanDto, SsoConnectionDto } from '@/lib/api/types';
import { useAuth } from '@/lib/auth/AuthProvider';
import { formatBytes, formatDate, formatNumber, providerName } from '@/lib/format';
import { useCursorList } from '@/lib/useCursorList';
import { useWs } from '@/lib/workspace';
import { PricingCards } from '@/features/landing/PricingCards';

const planBlocked = (e: unknown) =>
  isStatus(e, 402) || (isStatus(e, 403) && (e as { code?: string }).code?.startsWith('ENTITLEMENT'));

function UpgradeHint({ feature }: { feature: string }) {
  return (
    <Flash variant="info" title={`${feature} is not included in your plan`}>
      Upgrade in{' '}
      <Link to="../billing" relative="path" className="link">
        Plan & usage
      </Link>{' '}
      to enable it.
    </Flash>
  );
}

/* ------------------------------ Authentication ----------------------------- */

export function SecurityPolicyPage() {
  const ws = useWs();
  const { api } = useAuth();
  const qc = useQueryClient();
  const policy = useQuery({
    queryKey: ['security-policy', ws.t],
    queryFn: () => api.getSecurityPolicy(ws.t),
  });
  const [requireMfa, setRequireMfa] = useState<boolean | null>(null);
  const [acr, setAcr] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () =>
      api.putSecurityPolicy(ws.t, {
        requireMfa: requireMfa ?? policy.data!.requireMfa,
        acceptedAcr: (acr ?? policy.data!.acceptedAcr.join(', '))
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      }),
    onSuccess: () => {
      toast.success('Policy saved');
      setRequireMfa(null);
      setAcr(null);
      void qc.invalidateQueries({ queryKey: ['security-policy', ws.t] });
    },
  });
  if (policy.isPending) return <PageSpinner />;
  if (policy.error) return <ErrorState error={policy.error} />;
  return (
    <div className="max-w-2xl space-y-5">
      <PageHeader
        title="Authentication policy"
        description="Requirements checked on every request to this workspace."
      />
      <Checkbox
        label="Require multi-factor authentication"
        description="Members must sign in with MFA at the identity provider (checked via the token’s amr/acr claims). You must satisfy it yourself before enabling."
        checked={requireMfa ?? policy.data.requireMfa}
        onChange={(e) => setRequireMfa(e.target.checked)}
      />
      <Field
        label="Accepted ACR values"
        hint="Comma-separated authentication context classes your identity provider issues for MFA logins (optional)."
      >
        <Input
          value={acr ?? policy.data.acceptedAcr.join(', ')}
          onChange={(e) => setAcr(e.target.value)}
          className="font-mono"
        />
      </Field>
      {save.error ? (
        planBlocked(save.error) ? (
          <UpgradeHint feature="MFA enforcement" />
        ) : (
          <ErrorState error={save.error} />
        )
      ) : null}
      <Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>
        Save policy
      </Button>
    </div>
  );
}

/* ----------------------------------- SSO ----------------------------------- */

const NAMEID = [
  ['urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress', 'Email address'],
  ['urn:oasis:names:tc:SAML:2.0:nameid-format:persistent', 'Persistent'],
  ['urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified', 'Unspecified'],
];

export function SsoSettingsPage() {
  const ws = useWs();
  const { api } = useAuth();
  const qc = useQueryClient();
  const sso = useQuery({ queryKey: ['sso', ws.t], queryFn: () => api.getSsoConnection(ws.t), retry: false });
  const missing = isStatus(sso.error, 404);
  const [form, setForm] = useState<SsoConnectionDto | null>(null);
  const [removing, setRemoving] = useState(false);
  const current: SsoConnectionDto = form ??
    sso.data ?? {
      displayName: '',
      idpEntityId: '',
      ssoUrl: '',
      signingCertificate: '',
      nameIdFormat: NAMEID[0]![0],
      allowedDomains: [],
      enforced: false,
      ownerBypass: true,
    };
  const set = (patch: Partial<SsoConnectionDto>) => setForm({ ...current, ...patch });
  const save = useMutation({
    mutationFn: () => api.putSsoConnection(ws.t, current),
    onSuccess: () => {
      toast.success('SSO connection saved');
      setForm(null);
      void qc.invalidateQueries({ queryKey: ['sso', ws.t] });
    },
  });
  const remove = useMutation({
    mutationFn: () => api.deleteSsoConnection(ws.t),
    onSuccess: () => {
      setRemoving(false);
      void qc.invalidateQueries({ queryKey: ['sso', ws.t] });
    },
  });
  if (sso.isPending) return <PageSpinner />;
  if (sso.error && !missing)
    return planBlocked(sso.error) ? (
      <UpgradeHint feature="SAML single sign-on" />
    ) : (
      <ErrorState error={sso.error} />
    );
  const valid =
    current.displayName &&
    current.idpEntityId &&
    /^https:\/\//.test(current.ssoUrl) &&
    current.signingCertificate.trim();
  return (
    <div className="max-w-2xl space-y-5">
      <PageHeader
        title="SAML single sign-on"
        description="Members sign in through your identity provider. Brokered by the platform’s identity service."
        actions={
          sso.data && (
            <Button variant="danger" onClick={() => setRemoving(true)}>
              Remove
            </Button>
          )
        }
      />
      {sso.data?.enforced && (
        <Flash variant="success">
          SSO is enforced. Members without an SSO session are refused
          {sso.data.ownerBypass ? ' (owners may still use break-glass sign-in)' : ''}.
        </Flash>
      )}
      <Field label="Display name" required>
        <Input
          value={current.displayName}
          onChange={(e) => set({ displayName: e.target.value })}
          placeholder="Acme Okta"
        />
      </Field>
      <Field label="IdP entity ID" required>
        <Input
          value={current.idpEntityId}
          onChange={(e) => set({ idpEntityId: e.target.value })}
          className="font-mono"
        />
      </Field>
      <Field label="SSO URL" required hint="HTTPS single sign-on endpoint of your IdP">
        <Input
          type="url"
          value={current.ssoUrl}
          onChange={(e) => set({ ssoUrl: e.target.value })}
          className="font-mono"
        />
      </Field>
      <Field
        label="Signing certificate"
        required
        hint="PEM or base64 X.509 certificate used to sign assertions"
      >
        <Textarea
          rows={6}
          value={current.signingCertificate}
          onChange={(e) => set({ signingCertificate: e.target.value })}
          className="font-mono text-xs"
          spellCheck={false}
        />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="NameID format">
          <Select
            value={current.nameIdFormat ?? NAMEID[0]![0]}
            onChange={(e) => set({ nameIdFormat: e.target.value })}
          >
            {NAMEID.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Allowed email domains" hint="Comma-separated, optional">
          <Input
            value={(current.allowedDomains ?? []).join(', ')}
            onChange={(e) =>
              set({
                allowedDomains: e.target.value
                  .split(',')
                  .map((s) => s.trim())
                  .filter(Boolean),
              })
            }
          />
        </Field>
      </div>
      <Checkbox
        label="Enforce SSO"
        description="Block members who did not sign in through this connection."
        checked={current.enforced}
        onChange={(e) => set({ enforced: e.target.checked })}
      />
      <Checkbox
        label="Owner break-glass"
        description="Owners can still sign in without SSO if the IdP is unavailable."
        checked={current.ownerBypass}
        onChange={(e) => set({ ownerBypass: e.target.checked })}
      />
      {save.error ? (
        planBlocked(save.error) ? (
          <UpgradeHint feature="SAML single sign-on" />
        ) : (
          <ErrorState error={save.error} />
        )
      ) : null}
      <Button variant="primary" disabled={!valid} loading={save.isPending} onClick={() => save.mutate()}>
        {sso.data ? 'Save changes' : 'Create connection'}
      </Button>
      <ConfirmDialog
        open={removing}
        onOpenChange={setRemoving}
        title="Remove the SSO connection?"
        confirmLabel="Remove"
        danger
        pending={remove.isPending}
        error={remove.error}
        onConfirm={() => remove.mutate()}
      >
        Members sign in with the platform’s default identity provider again.
      </ConfirmDialog>
    </div>
  );
}

/* ----------------------------------- SCIM ---------------------------------- */

export function ScimSettingsPage() {
  const ws = useWs();
  const { api } = useAuth();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [days, setDays] = useState('365');
  const [secret, setSecret] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const tokens = useQuery({ queryKey: ['scim-tokens', ws.t], queryFn: () => api.listScimTokens(ws.t) });
  const create = useMutation({
    mutationFn: () => api.createScimToken(ws.t, { name: name.trim(), expiresInDays: Number(days) }),
    onSuccess: (t) => {
      setOpen(false);
      setName('');
      setSecret(t.token ?? null);
      void qc.invalidateQueries({ queryKey: ['scim-tokens', ws.t] });
    },
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api.revokeScimToken(ws.t, id),
    onSuccess: () => {
      setRevoking(null);
      void qc.invalidateQueries({ queryKey: ['scim-tokens', ws.t] });
    },
  });
  const baseUrl = `${config.publicUrl}/api/v1/scim/v2`;
  if (tokens.error && planBlocked(tokens.error)) return <UpgradeHint feature="SCIM provisioning" />;
  return (
    <div className="space-y-6">
      <PageHeader
        title="SCIM provisioning"
        description="Let your identity provider create, update and deactivate members automatically (SCIM 2.0)."
        actions={
          <Button variant="primary" leadingIcon={PlusIcon} onClick={() => setOpen(true)}>
            New token
          </Button>
        }
      />
      <Box header={<span className="font-semibold">Connection details</span>}>
        <div className="space-y-2 p-4 text-sm">
          <p>SCIM base URL</p>
          <div className="flex items-center gap-2 rounded-md border border-default bg-inset px-3 py-1.5">
            <code className="min-w-0 flex-1 truncate font-mono text-xs">{baseUrl}</code>
            <CopyButton value={baseUrl} />
          </div>
          <p className="text-muted">
            Authentication: HTTP header <code className="font-mono">Authorization: Bearer &lt;token&gt;</code>
            . Deactivated users lose access and their sessions are revoked.
          </p>
        </div>
      </Box>
      {tokens.isPending ? (
        <SkeletonRows />
      ) : tokens.error ? (
        <ErrorState error={tokens.error} />
      ) : tokens.data.items.length === 0 ? (
        <Box>
          <Blankslate compact icon={SyncIcon} title="No SCIM tokens" />
        </Box>
      ) : (
        <Box>
          {tokens.data.items.map((t) => (
            <div key={t.id} className="box-row flex flex-wrap items-center gap-3">
              <KeyIcon size={16} className="text-muted" />
              <div className="min-w-0 flex-1">
                <p className="font-medium">
                  {t.name} <code className="ml-1 font-mono text-xs text-muted">{t.displayPrefix}…</code>
                </p>
                <p className="text-xs text-muted">
                  created <RelativeTime iso={t.createdAt} /> ·{' '}
                  {t.lastUsedAt ? (
                    <>
                      last used <RelativeTime iso={t.lastUsedAt} />
                    </>
                  ) : (
                    'never used'
                  )}{' '}
                  · expires {formatDate(t.expiresAt)}
                </p>
              </div>
              <Label tone={t.status === 'ACTIVE' ? 'success' : 'neutral'}>{t.status.toLowerCase()}</Label>
              {t.status === 'ACTIVE' && (
                <Button size="sm" variant="danger" onClick={() => setRevoking(t.id)}>
                  Revoke
                </Button>
              )}
            </div>
          ))}
        </Box>
      )}
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="New SCIM token"
        footer={
          <>
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              variant="primary"
              disabled={!name.trim()}
              loading={create.isPending}
              onClick={() => create.mutate()}
            >
              Create token
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Name" required>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Okta provisioning"
              autoFocus
            />
          </Field>
          <Field label="Expires in">
            <Select value={days} onChange={(e) => setDays(e.target.value)}>
              <option value="90">90 days</option>
              <option value="180">180 days</option>
              <option value="365">1 year</option>
            </Select>
          </Field>
          {create.error ? (
            planBlocked(create.error) ? (
              <UpgradeHint feature="SCIM provisioning" />
            ) : (
              <ErrorState error={create.error} />
            )
          ) : null}
        </div>
      </Dialog>
      <SecretDialog
        open={!!secret}
        onClose={() => setSecret(null)}
        title="SCIM token"
        secret={secret}
        description="Paste it into your identity provider’s SCIM settings. It is not shown again."
      />
      <ConfirmDialog
        open={!!revoking}
        onOpenChange={(o) => !o && setRevoking(null)}
        title="Revoke this SCIM token?"
        confirmLabel="Revoke"
        danger
        pending={revoke.isPending}
        error={revoke.error}
        onConfirm={() => revoking && revoke.mutate(revoking)}
      >
        Provisioning from your identity provider stops until a new token is configured.
      </ConfirmDialog>
    </div>
  );
}

/* --------------------------------- Billing --------------------------------- */

function usageValue(unit: string, n: number) {
  return unit === 'bytes' ? formatBytes(n) : formatNumber(n);
}

export function BillingPage() {
  const ws = useWs();
  const { api } = useAuth();
  const qc = useQueryClient();
  const [choosing, setChoosing] = useState<PlanDto | null>(null);
  const [confirm, setConfirm] = useState<null | 'cancel'>(null);
  const sub = useQuery({ queryKey: ['subscription', ws.t], queryFn: () => api.getSubscription(ws.t) });
  const usage = useQuery({ queryKey: ['usage', ws.t], queryFn: () => api.getUsage(ws.t) });
  const plans = useQuery({ queryKey: ['plans'], queryFn: () => api.listPlans() });
  const canManage = ws.can('tenant.billing.manage');
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['subscription', ws.t] });
    void qc.invalidateQueries({ queryKey: ['usage', ws.t] });
  };
  const change = useMutation({
    mutationFn: (key: string) => api.changePlan(ws.t, key),
    onSuccess: (r) => {
      setChoosing(null);
      if (r.checkoutUrl && /^https:\/\//.test(r.checkoutUrl)) {
        window.location.assign(r.checkoutUrl);
        return;
      }
      toast.success(r.status === 'pending' ? 'Plan change requested' : 'Plan updated');
      refresh();
    },
  });
  const cancel = useMutation({
    mutationFn: () => api.cancelSubscription(ws.t),
    onSuccess: () => {
      setConfirm(null);
      refresh();
    },
  });
  const resume = useMutation({ mutationFn: () => api.resumeSubscription(ws.t), onSuccess: refresh });
  if (sub.isPending) return <PageSpinner />;
  if (sub.error) return <ErrorState error={sub.error} />;
  const s = sub.data.subscription;
  return (
    <div className="space-y-8">
      <PageHeader title="Plan & usage" />
      <div className="grid gap-4 md:grid-cols-3">
        <div className="box p-5 md:col-span-2">
          <div className="flex flex-wrap items-center gap-2">
            <CreditCardIcon size={20} className="text-brand-fg" />
            <h2 className="text-xl font-semibold">{sub.data.effectivePlan.name}</h2>
            <Label
              tone={
                s.status === 'ACTIVE'
                  ? 'success'
                  : s.status === 'TRIALING'
                    ? 'info'
                    : s.status === 'PAST_DUE'
                      ? 'warning'
                      : 'danger'
              }
            >
              {s.status.toLowerCase().replace('_', ' ')}
            </Label>
            {sub.data.effectivePlan.fallback && <Label tone="warning">Fallback plan</Label>}
          </div>
          <div className="mt-3">
            <KeyValue
              items={[
                {
                  label: 'Current period',
                  value: `${formatDate(s.currentPeriodStart)} – ${formatDate(s.currentPeriodEnd)}`,
                },
                ...(s.trialEndsAt ? [{ label: 'Trial ends', value: formatDate(s.trialEndsAt) }] : []),
                ...(s.requestedPlan
                  ? [{ label: 'Requested plan', value: `${s.requestedPlan.name} (pending)` }]
                  : []),
                { label: 'Billing provider', value: providerName(sub.data.provider) },
              ]}
            />
          </div>
          {s.cancelAtPeriodEnd && (
            <Flash variant="warning" className="mt-4" title="Cancellation scheduled">
              The workspace moves to the Community plan on {formatDate(s.currentPeriodEnd)}.
            </Flash>
          )}
          {s.status === 'PAST_DUE' && (
            <Flash variant="danger" className="mt-4" title="Payment past due">
              Update payment with your billing provider to avoid losing paid features.
            </Flash>
          )}
          {canManage && (
            <div className="mt-4 flex gap-2">
              {s.cancelAtPeriodEnd ? (
                <Button loading={resume.isPending} onClick={() => resume.mutate()}>
                  Resume subscription
                </Button>
              ) : s.plan.key !== 'community' ? (
                <Button variant="danger" onClick={() => setConfirm('cancel')}>
                  Cancel subscription
                </Button>
              ) : null}
            </div>
          )}
          {resume.error || change.error ? (
            <ErrorState error={resume.error ?? change.error} className="mt-3" />
          ) : null}
        </div>
        <div className="box p-5">
          <h3 className="font-semibold">Overrides</h3>
          {Object.keys(sub.data.overrides).length === 0 ? (
            <p className="mt-2 text-sm text-muted">No custom limits.</p>
          ) : (
            <ul className="mt-2 space-y-1 text-sm">
              {Object.entries(sub.data.overrides).map(([k, v]) => (
                <li key={k}>
                  <code className="font-mono text-xs">{k}</code>: {v.value}{' '}
                  <span className="text-muted">({v.reason})</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
      <section>
        <SectionHeader
          title="Usage this period"
          description={usage.data ? `Since ${formatDate(usage.data.periodStart)}` : undefined}
        />
        {usage.isPending ? (
          <SkeletonRows />
        ) : usage.error ? (
          <ErrorState error={usage.error} />
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {usage.data.items.map((u) => (
              <div key={u.key} className="box p-4">
                <div className="mb-2 flex justify-between text-sm">
                  <span className="font-medium">{u.description}</span>
                  <span className="text-muted">
                    {u.unit === 'days'
                      ? `${u.limit} days`
                      : `${usageValue(u.unit, u.used)} ${u.limit >= 0 ? `of ${usageValue(u.unit, u.limit)}` : '· unlimited'}`}
                  </span>
                </div>
                {u.unit === 'days' ? (
                  <p className="text-xs text-muted">Events older than this are deleted.</p>
                ) : u.limit >= 0 ? (
                  <ProgressBar value={u.used} max={u.limit} label={u.description} />
                ) : (
                  <p className="text-xs text-muted">No limit on your plan</p>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
      <section>
        <SectionHeader title="Plans" />
        {plans.data && (
          <PricingCards
            plans={plans.data.items}
            current={s.plan.key}
            onChoose={canManage ? setChoosing : undefined}
          />
        )}
      </section>
      <ConfirmDialog
        open={!!choosing}
        onOpenChange={(o) => !o && setChoosing(null)}
        title={`Switch to ${choosing?.name}?`}
        confirmLabel="Confirm plan change"
        pending={change.isPending}
        error={change.error}
        onConfirm={() => choosing && change.mutate(choosing.key)}
      >
        {choosing?.priceMonthlyCents === null
          ? 'Enterprise plans are arranged with sales; your request is recorded for the platform team.'
          : 'Limits change immediately. You may be redirected to the billing provider to confirm payment.'}
      </ConfirmDialog>
      <ConfirmDialog
        open={confirm === 'cancel'}
        onOpenChange={(o) => !o && setConfirm(null)}
        title="Cancel the subscription?"
        confirmLabel="Cancel at period end"
        danger
        pending={cancel.isPending}
        error={cancel.error}
        onConfirm={() => cancel.mutate()}
      >
        Paid features remain until the end of the current period.
      </ConfirmDialog>
    </div>
  );
}

/* -------------------------------- Audit log -------------------------------- */

export function AuditLogPage() {
  const ws = useWs();
  const { api } = useAuth();
  const [filter, setFilter] = useState('');
  const members = useQuery({
    queryKey: ['members', ws.t, 'all'],
    queryFn: () => api.listMembers(ws.t, { limit: 100 }),
  });
  const list = useCursorList(['audit', ws.t], (cursor) => api.listAuditLogs(ws.t, { limit: 50, cursor }));
  const actor = (id: string | null) =>
    id ? (members.data?.items.find((m) => m.user.id === id)?.user.username ?? id.slice(0, 8)) : 'system';
  const items = list.items.filter(
    (e) => !filter || e.action.includes(filter) || e.targetType.includes(filter),
  );
  return (
    <div>
      <PageHeader
        title="Audit log"
        description="Every change in this workspace, recorded in the same transaction as the change itself."
      />
      <Input
        className="mb-4 max-w-sm"
        placeholder="Filter by action or target, e.g. deployment"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        aria-label="Filter audit log"
      />
      {list.isPending ? (
        <SkeletonRows rows={8} />
      ) : list.error ? (
        <ErrorState error={list.error} />
      ) : items.length === 0 ? (
        <Box>
          <Blankslate compact icon={LogIcon} title="No events" />
        </Box>
      ) : (
        <Box>
          {items.map((e) => (
            <details key={e.id} className="box-row">
              <summary className="flex cursor-pointer list-none flex-wrap items-center gap-3 text-sm">
                <code className="font-mono text-[13px] font-semibold">{e.action}</code>
                <span className="text-muted">by {actor(e.actorUserId)}</span>
                <span className="text-muted">on {e.targetType}</span>
                <span className="ml-auto text-xs text-muted">
                  <RelativeTime iso={e.createdAt} />
                </span>
              </summary>
              <div className="mt-2 space-y-1 text-xs text-muted">
                <p>
                  Target <code className="font-mono">{e.targetId}</code> · request{' '}
                  <code className="font-mono">{e.requestId}</code>
                </p>
                {Object.keys(e.metadata).length > 0 && (
                  <pre className="overflow-x-auto rounded-md bg-inset p-2 font-mono">
                    {JSON.stringify(e.metadata, null, 2)}
                  </pre>
                )}
              </div>
            </details>
          ))}
        </Box>
      )}
      <LoadMore {...list.loadMore} />
    </div>
  );
}
