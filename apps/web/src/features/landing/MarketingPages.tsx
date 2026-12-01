import { LockIcon, ShieldCheckIcon, type Icon } from '@primer/octicons-react';
import { useQuery } from '@tanstack/react-query';
import { PublicPage } from '@/components/layout/Public';
import { useAuth } from '@/lib/auth/AuthProvider';
import type { PlanDto } from '@/lib/api/types';
import { PricingCards } from './PricingCards';

/* Mirrors the platform's seeded plan catalogue; signed-in users see the live one. */
const STATIC_PLANS: PlanDto[] = [
  {
    key: 'community',
    name: 'Community',
    description: 'Individuals and small teams getting started',
    trialDays: 0,
    priceMonthlyCents: 0,
    currency: 'USD',
    entitlements: {
      'seats.max': 5,
      'repositories.private.max': 10,
      'conversions.monthly': 200,
      'api.requests.monthly': 100000,
      'storage.bytes': 1073741824,
      'integrations.max': 2,
      'connectors.max': 1,
      'audit.retention_days': 30,
      'sso.enterprise': 0,
      'identity.scim': 0,
      'security.mfa_enforcement': 0,
      'git.dedicated_instance': 0,
      'deployments.advanced': 0,
      'api.service_accounts': 0,
    },
  },
  {
    key: 'team',
    name: 'Team',
    description: 'SOC and detection-engineering teams',
    trialDays: 14,
    priceMonthlyCents: 4900,
    currency: 'USD',
    entitlements: {
      'seats.max': 50,
      'repositories.private.max': 200,
      'conversions.monthly': 10000,
      'api.requests.monthly': 2000000,
      'storage.bytes': 53687091200,
      'integrations.max': 20,
      'connectors.max': 10,
      'audit.retention_days': 365,
      'sso.enterprise': 0,
      'identity.scim': 0,
      'security.mfa_enforcement': 1,
      'git.dedicated_instance': 0,
      'deployments.advanced': 1,
      'api.service_accounts': 20,
    },
  },
  {
    key: 'enterprise',
    name: 'Enterprise',
    description: 'Large organizations: SSO, SCIM, dedicated Git hosting, contract terms',
    trialDays: 0,
    priceMonthlyCents: null,
    currency: null,
    entitlements: {
      'seats.max': -1,
      'repositories.private.max': -1,
      'conversions.monthly': -1,
      'api.requests.monthly': -1,
      'storage.bytes': -1,
      'integrations.max': -1,
      'connectors.max': -1,
      'audit.retention_days': 2555,
      'sso.enterprise': 1,
      'identity.scim': 1,
      'security.mfa_enforcement': 1,
      'git.dedicated_instance': 1,
      'deployments.advanced': 1,
      'api.service_accounts': -1,
    },
  },
];

export function PricingPage() {
  const { api, status, signIn } = useAuth();
  const live = useQuery({
    queryKey: ['plans'],
    queryFn: () => api.listPlans(),
    enabled: status === 'authenticated',
  });
  const plans = live.data?.items.length ? live.data.items : STATIC_PLANS;
  return (
    <PublicPage>
      <section className="hero-glow">
        <div className="container-app py-16 text-center">
          <h1 className="text-5xl font-semibold tracking-tight">Plans for every detection team</h1>
          <p className="mx-auto mt-4 max-w-2xl text-lg text-muted">
            Start free. Upgrade when your team, your rule library and your integrations grow.
          </p>
        </div>
      </section>
      <section className="container-app pb-24 pt-4">
        <PricingCards plans={plans} onChoose={() => void signIn('/dashboard')} />
        <p className="mt-10 text-center text-sm text-muted">
          Prices in USD, billed monthly per workspace. Plans can be changed at any time from workspace billing
          settings.
        </p>
      </section>
    </PublicPage>
  );
}

const SECURITY: { icon: Icon; title: string; text: string }[] = [
  {
    icon: LockIcon,
    title: 'Tenant isolation in the database',
    text: 'Every workspace table uses forced PostgreSQL row-level security; the application role cannot bypass it. Resources of other workspaces answer 404.',
  },
  {
    icon: ShieldCheckIcon,
    title: 'No passwords stored',
    text: 'Sign-in is delegated to your identity provider over OpenID Connect with PKCE. Enterprise workspaces can enforce SAML SSO, MFA and SCIM provisioning.',
  },
  {
    icon: LockIcon,
    title: 'Credentials are write-only',
    text: 'SIEM credentials are envelope-encrypted (per-secret data keys, KMS-wrapped) and never returned by the API. With the connector agent they never leave your network.',
  },
  {
    icon: ShieldCheckIcon,
    title: 'Human approval before production',
    text: 'Deployment policies require approvals; state transitions are enforced by the database. Authors cannot approve their own deployments.',
  },
  {
    icon: LockIcon,
    title: 'Untrusted content stays untrusted',
    text: 'Repository content and AI-assisted conversions are treated as untrusted input. AI-generated queries are never executed automatically.',
  },
  {
    icon: ShieldCheckIcon,
    title: 'Auditable by design',
    text: 'Every change is written to the workspace audit log in the same transaction. Outbound calls are protected against SSRF; webhooks are signed.',
  },
];

export function SecurityPage() {
  return (
    <PublicPage>
      <section className="hero-glow">
        <div className="container-app py-16 text-center">
          <h1 className="text-5xl font-semibold tracking-tight">Security built into the platform</h1>
          <p className="mx-auto mt-4 max-w-2xl text-lg text-muted">
            SEP holds your detection logic and the keys to your SIEMs. These are the controls that protect
            them.
          </p>
        </div>
      </section>
      <section className="container-app pb-20">
        <div className="grid gap-px overflow-hidden rounded-xl border border-default bg-default md:grid-cols-2 lg:grid-cols-3">
          {SECURITY.map(({ icon: I, title, text }) => (
            <div key={title} className="bg-surface p-7">
              <I size={24} className="text-brand-fg" />
              <h2 className="mt-4 text-lg font-semibold">{title}</h2>
              <p className="mt-2 text-muted">{text}</p>
            </div>
          ))}
        </div>
      </section>
    </PublicPage>
  );
}
