import { CheckCircleIcon, DashIcon, StarFillIcon } from '@primer/octicons-react';
import { clsx } from 'clsx';
import { Button } from '@/components/ui/Button';
import type { PlanDto } from '@/lib/api/types';
import { formatBytes, formatMoney, formatNumber } from '@/lib/format';

type Kind = 'count' | 'bytes' | 'flag' | 'days';

/** Plan entitlements shown on every card, in this order. */
const FEATURES: { key: string; kind: Kind; label: string; unit?: (v: string) => string }[] = [
  { key: 'seats.max', kind: 'count', label: 'Members', unit: (v) => `${v} members` },
  {
    key: 'repositories.private.max',
    kind: 'count',
    label: 'Private repositories',
    unit: (v) => `${v} private repositories`,
  },
  {
    key: 'conversions.monthly',
    kind: 'count',
    label: 'Query conversions',
    unit: (v) => `${v} query conversions / month`,
  },
  {
    key: 'api.requests.monthly',
    kind: 'count',
    label: 'API requests',
    unit: (v) => `${v} API requests / month`,
  },
  { key: 'storage.bytes', kind: 'bytes', label: 'Git storage', unit: (v) => `${v} Git storage` },
  {
    key: 'integrations.max',
    kind: 'count',
    label: 'SIEM integrations',
    unit: (v) => `${v} SIEM integrations`,
  },
  {
    key: 'connectors.max',
    kind: 'count',
    label: 'Connector agents',
    unit: (v) => `${v} connector agents`,
  },
  {
    key: 'audit.retention_days',
    kind: 'days',
    label: 'Audit log retention',
    unit: (v) => `${v} audit log retention`,
  },
  {
    key: 'api.service_accounts',
    kind: 'count',
    label: 'Service accounts (API keys)',
    unit: (v) => `${v} service accounts (API keys)`,
  },
  { key: 'deployments.advanced', kind: 'flag', label: 'Advanced deployment policies' },
  { key: 'security.mfa_enforcement', kind: 'flag', label: 'MFA enforcement' },
  { key: 'sso.enterprise', kind: 'flag', label: 'SAML single sign-on' },
  { key: 'identity.scim', kind: 'flag', label: 'SCIM provisioning' },
  { key: 'git.dedicated_instance', kind: 'flag', label: 'Dedicated Git hosting' },
];

/** Card text for one entitlement, and whether the plan includes it. */
export function featureLine(
  plan: PlanDto,
  f: (typeof FEATURES)[number],
): { text: string; included: boolean } {
  const value = plan.entitlements[f.key];
  if (value === undefined || value === 0) return { text: f.label, included: false };
  if (f.kind === 'flag') return { text: f.label, included: value > 0 };
  if (value < 0) return { text: f.unit ? f.unit('Unlimited') : f.label, included: true };
  if (value === 1 && f.unit) return { text: singular(f.unit('1')), included: true };
  const shown =
    f.kind === 'bytes' ? formatBytes(value) : f.kind === 'days' ? `${value}-day` : formatNumber(value);
  return { text: f.unit ? f.unit(shown) : f.label, included: true };
}

/** "1 connector agents" -> "1 connector agent" (the counted noun is the plural word). */
function singular(text: string): string {
  return text.replace(/\b(members|repositories|conversions|requests|integrations|agents|accounts)\b/, (w) =>
    w === 'repositories' ? 'repository' : w.slice(0, -1),
  );
}

const HIGHLIGHTED = 'team';

function PriceBlock({ plan }: { plan: PlanDto }) {
  const custom = plan.priceMonthlyCents === null;
  const free = plan.priceMonthlyCents === 0;
  return (
    <>
      <p className="mt-6 mb-1 flex items-end gap-1.5">
        <span className="text-4xl font-extrabold tracking-tight">
          {custom ? 'Custom' : free ? 'Free' : formatMoney(plan.priceMonthlyCents, plan.currency)}
        </span>
        {!custom && !free && <span className="pb-1 text-base text-muted">/month</span>}
      </p>
      <p className="mb-1 text-xs text-muted">
        {custom
          ? 'Contract terms arranged with sales'
          : free
            ? 'Free forever'
            : 'Billed monthly per workspace'}
      </p>
    </>
  );
}

/**
 * Plan cards (public pricing page and workspace billing). Prices and limits come
 * from the plan catalogue; only the "Team" plan is highlighted.
 */
export function PricingCards({
  plans,
  current,
  onChoose,
}: {
  plans: PlanDto[];
  current?: string;
  onChoose?: (p: PlanDto) => void;
}) {
  return (
    <div className="mx-auto grid w-full max-w-5xl grid-cols-1 gap-6 md:grid-cols-3 md:items-stretch">
      {plans.map((plan) => {
        const highlighted = plan.key === HIGHLIGHTED;
        const isCurrent = current === plan.key;
        return (
          <article
            key={plan.key}
            aria-label={`${plan.name} plan`}
            className={clsx(
              'relative flex w-full flex-col overflow-hidden rounded-xl border bg-surface shadow-sm transition-shadow',
              highlighted
                ? 'z-10 border-brand/60 shadow-overlay md:scale-105'
                : 'border-default hover:shadow-overlay',
            )}
          >
            <div className={clsx('border-b border-default p-5', highlighted && 'bg-brand-subtle/50')}>
              <div className="absolute top-3 right-3 flex items-center gap-1.5">
                {highlighted && (
                  <span className="inline-flex items-center gap-1 rounded-md border border-default bg-surface px-2 py-0.5 text-xs font-medium">
                    <StarFillIcon size={12} className="text-accent" /> Popular
                  </span>
                )}
                {plan.trialDays > 0 && (
                  <span className="rounded-md bg-brand px-2 py-0.5 text-xs font-medium text-on-emphasis">
                    {plan.trialDays}-day trial
                  </span>
                )}
                {isCurrent && (
                  <span className="rounded-md border border-success/50 bg-success-subtle px-2 py-0.5 text-xs font-medium text-success">
                    Current
                  </span>
                )}
              </div>
              <h3 className="pr-28 text-lg font-semibold">{plan.name}</h3>
              <p className="mt-0.5 min-h-[3.75rem] text-sm text-muted">{plan.description}</p>
              <PriceBlock plan={plan} />
            </div>
            <ul
              className={clsx('flex-1 space-y-3 px-5 pt-6 pb-8 text-sm', highlighted && 'bg-brand-subtle/20')}
            >
              {FEATURES.map((f) => {
                const line = featureLine(plan, f);
                return (
                  <li
                    key={f.key}
                    className={clsx('flex items-start gap-2', line.included ? 'text-muted' : 'text-faint')}
                  >
                    {line.included ? (
                      <CheckCircleIcon
                        size={16}
                        className="mt-0.5 shrink-0 text-brand-fg"
                        aria-label="Included"
                      />
                    ) : (
                      <DashIcon size={16} className="mt-0.5 shrink-0" aria-label="Not included" />
                    )}
                    <span className={clsx(!line.included && 'line-through decoration-faint/60')}>
                      {line.text}
                    </span>
                  </li>
                );
              })}
            </ul>
            {onChoose && (
              <div
                className={clsx('mt-auto border-t border-default p-3', highlighted && 'bg-brand-subtle/50')}
              >
                <Button
                  block
                  variant={highlighted ? 'primary' : 'default'}
                  disabled={isCurrent}
                  onClick={() => onChoose(plan)}
                >
                  {isCurrent
                    ? 'Current plan'
                    : plan.priceMonthlyCents === null
                      ? 'Contact sales'
                      : plan.trialDays > 0
                        ? 'Start free trial'
                        : `Choose ${plan.name}`}
                </Button>
              </div>
            )}
          </article>
        );
      })}
    </div>
  );
}
