import {
  ArrowRightIcon,
  CheckCircleFillIcon,
  CheckIcon,
  ClockIcon,
  CodeReviewIcon,
  GitBranchIcon,
  GitPullRequestIcon,
  GraphIcon,
  HomeIcon,
  IssueOpenedIcon,
  KeyIcon,
  LockIcon,
  PeopleIcon,
  RocketIcon,
  ServerIcon,
  ShieldCheckIcon,
  XCircleFillIcon,
  type Icon,
} from '@primer/octicons-react';
import { clsx } from 'clsx';
import { useEffect, useRef, type ReactNode } from 'react';
import { PublicPage } from '@/components/layout/Public';
import {
  CinematicBackdrop,
  Eyebrow,
  gsap,
  MagneticPill,
  Marquee,
  reducedMotion,
  useScrollReveal,
} from '@/components/ui/cinematic';
import { Label } from '@/components/ui/Display';
import { CinematicFooter } from '@/components/ui/motion-footer';
import { useAuth } from '@/lib/auth/AuthProvider';

/* Illustrations below are static renderings of SEP's own UI (marketing visuals). */

function AppPreview() {
  const prs = [
    {
      title: 'Tune LSASS access detection',
      n: 42,
      meta: 'soc/windows-detections · 2h',
      state: 'ok' as const,
    },
    { title: 'Convert failed-logon rule to XQL', n: 41, meta: 'soc/identity · 5h', state: 'fail' as const },
    {
      title: 'Add T1059.001 encoded PowerShell',
      n: 39,
      meta: 'soc/windows-detections · 1d',
      state: 'pending' as const,
    },
  ];
  return (
    <div className="cine-glass mx-auto max-w-[1180px] rounded-[28px] p-2 md:p-3">
      <div className="overflow-hidden rounded-[20px] border border-default bg-surface">
        <div>
          <div className="grid md:grid-cols-[220px_1fr_1.15fr]">
            <aside className="hidden border-r border-default p-4 md:block">
              <div className="space-y-1 text-sm">
                {[
                  [HomeIcon, 'Home'],
                  [GitPullRequestIcon, 'Pull requests'],
                  [ShieldCheckIcon, 'Rules'],
                  [GraphIcon, 'Coverage'],
                  [RocketIcon, 'Deployments'],
                ].map(([I, label], i) => {
                  const Ico = I as Icon;
                  return (
                    <div
                      key={i}
                      className={clsx(
                        'flex items-center gap-2 rounded-md px-2 py-1.5',
                        i === 1 && 'bg-subtle font-semibold',
                      )}
                    >
                      <Ico size={16} className="text-muted" /> {label as string}
                    </div>
                  );
                })}
              </div>
            </aside>
            <section className="border-r border-default">
              <div className="border-b border-default px-4 py-3 font-semibold">Pull requests</div>
              <div className="flex gap-2 border-b border-default px-4 py-2 text-sm">
                <span className="rounded-md bg-subtle px-2 py-0.5">Review requests</span>
                <span className="px-2 py-0.5 text-muted">Created</span>
              </div>
              <ul>
                {prs.map((pr, i) => (
                  <li key={pr.n} className={clsx('flex gap-3 px-4 py-3 text-sm', i === 1 && 'bg-subtle/70')}>
                    <GitPullRequestIcon size={16} className="mt-0.5 text-success" />
                    <div className="min-w-0">
                      <p className="font-medium">
                        {pr.title} <span className="text-muted">#{pr.n}</span>{' '}
                        {pr.state === 'ok' && <CheckIcon size={14} className="text-success" />}
                        {pr.state === 'fail' && <XCircleFillIcon size={14} className="text-danger" />}
                        {pr.state === 'pending' && (
                          <span className="inline-block h-2 w-2 rounded-full bg-accent" />
                        )}
                      </p>
                      <p className="text-xs text-muted">{pr.meta}</p>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
            <section className="hidden md:block">
              <div className="flex items-center gap-2 border-b border-default px-4 py-3">
                <span className="inline-flex items-center gap-1.5 rounded-md bg-subtle px-2 py-1 text-sm font-medium">
                  <GitPullRequestIcon size={14} className="text-success" /> Tune LSASS access detection
                </span>
              </div>
              <div className="space-y-3 p-4 text-sm">
                <div className="flex items-center justify-between">
                  <span className="font-semibold">rules/windows/lsass.yml</span>
                  <Label tone="warning" icon={ClockIcon}>
                    Review required
                  </Label>
                </div>
                <pre className="overflow-hidden rounded-md border border-default bg-inset p-3 font-mono text-[12px] leading-relaxed">
                  {`name: LSASS memory access
severity: `}
                  <span className="text-danger line-through">high</span>{' '}
                  <span className="text-success">critical</span>
                  {`
mitre:
  techniques: [T1003.001]
query:
  dialect: cortex-xsiam:xql`}
                </pre>
                <div className="rounded-md border border-default">
                  <p className="border-b border-default px-3 py-2 font-medium">Checks</p>
                  {[
                    ['Schema validation', true],
                    ['MITRE ATT&CK mapping', true],
                    ['XQL syntax', true],
                  ].map(([label]) => (
                    <p key={label as string} className="flex items-center gap-2 px-3 py-1.5">
                      <CheckCircleFillIcon size={14} className="text-success" /> {label as string}
                      <Label className="ml-auto">Required</Label>
                    </p>
                  ))}
                </div>
              </div>
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}

function FeatureCard({
  id,
  visual,
  title,
  subtitle,
  children,
  className,
}: {
  id: string;
  visual: ReactNode;
  title: string;
  subtitle: string;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <article
      id={id}
      data-reveal
      className={clsx(
        'cine-glass cine-glass-hover flex scroll-mt-24 flex-col rounded-[28px] p-5 md:p-7',
        className,
      )}
    >
      <div className="grid-bg flex-1 rounded-2xl border border-default/70 bg-canvas/70 p-4 md:p-5">
        {visual}
      </div>
      <h3 className="mt-7 text-2xl font-bold tracking-tight">{title}</h3>
      <p className="mt-1 text-lg text-muted">{subtitle}</p>
      {children && <div className="mt-3 text-muted">{children}</div>}
    </article>
  );
}

function CardShell({ accent, children }: { accent: string; children: ReactNode }) {
  return (
    <div
      className="overflow-hidden rounded-xl border border-default bg-surface shadow-sm"
      style={{ borderLeft: `4px solid ${accent}` }}
    >
      {children}
    </div>
  );
}

const ConversionVisual = (
  <CardShell accent="var(--info)">
    <div className="border-b border-default px-4 py-2 text-sm font-semibold">Microsoft KQL → Splunk SPL</div>
    <pre className="whitespace-pre-wrap border-b border-default bg-inset px-4 py-3 font-mono text-[12px] leading-relaxed">
      {
        'DeviceProcessEvents\n| where FileName =~ "powershell.exe"\n    and ProcessCommandLine contains "-enc"'
      }
    </pre>
    <pre className="whitespace-pre-wrap px-4 py-3 font-mono text-[12px] leading-relaxed text-brand-fg">
      {'tag=process tag=report process_name="powershell.exe" process="*-enc*"'}
    </pre>
    <div className="flex items-center gap-2 border-t border-default px-4 py-2 text-xs">
      <Label tone="success">Deterministic</Label>
      <span className="text-muted">field mappings applied · 0 unsupported</span>
    </div>
  </CardShell>
);

const DeploymentVisual = (
  <CardShell accent="var(--accent)">
    <div className="border-b border-default px-4 py-2 text-sm font-semibold">
      Deploy “Many failed logons” → Splunk production
    </div>
    <ol className="space-y-2.5 px-4 py-3 text-sm">
      {[
        ['Requested by alice', 'done'],
        ['Approved by bob (1 of 1 required)', 'done'],
        ['Running on Splunk production', 'active'],
        ['Succeeded', 'todo'],
      ].map(([label, state]) => (
        <li key={label} className="flex items-center gap-2">
          {state === 'done' ? (
            <CheckCircleFillIcon size={16} className="text-success" />
          ) : state === 'active' ? (
            <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-accent border-t-transparent" />
          ) : (
            <span className="inline-block h-4 w-4 rounded-full border-2 border-default" />
          )}
          <span className={state === 'todo' ? 'text-muted' : ''}>{label}</span>
        </li>
      ))}
    </ol>
  </CardShell>
);

const CoverageVisual = (
  <CardShell accent="var(--brand)">
    <div className="border-b border-default px-4 py-2 text-sm font-semibold">MITRE ATT&CK coverage</div>
    <div className="grid grid-cols-8 gap-1 p-4">
      {Array.from({ length: 48 }, (_, i) => {
        const level = [0, 1, 3, 0, 2, 4, 1, 0, 2, 3, 0, 1][i % 12]!;
        const bg = [
          'var(--bg-subtle)',
          'var(--brand-subtle)',
          'color-mix(in srgb, var(--brand) 45%, var(--bg-surface))',
          'color-mix(in srgb, var(--brand) 70%, var(--bg-surface))',
          'var(--brand)',
        ][level];
        return <span key={i} className="h-5 rounded-sm" style={{ background: bg }} />;
      })}
    </div>
  </CardShell>
);

const PrVisual = (
  <CardShell accent="var(--success)">
    <div className="px-4 py-3">
      <p className="font-semibold">
        Raise LSASS severity <span className="font-normal text-muted">#42</span>
      </p>
      <p className="mt-1 flex items-center gap-2 text-xs text-muted">
        <Label tone="success" icon={GitPullRequestIcon}>
          Open
        </Label>{' '}
        feature/lsass → main
      </p>
    </div>
    <div className="space-y-1.5 border-t border-default px-4 py-3 text-sm">
      <p className="flex items-center gap-2">
        <CodeReviewIcon size={14} className="text-success" /> bob approved these changes
      </p>
      <p className="flex items-center gap-2">
        <GitBranchIcon size={14} className="text-muted" /> Branch protection: 1 approval required
      </p>
    </div>
  </CardShell>
);

const ConnectorVisual = (
  <CardShell accent="var(--done)">
    <div className="border-b border-default px-4 py-2 text-sm font-semibold">dc1-agent</div>
    <div className="space-y-2 px-4 py-3 text-sm">
      <p className="flex items-center gap-2">
        <span className="h-2 w-2 rounded-full bg-success" /> Online · mTLS · outbound only
      </p>
      <p className="flex items-center gap-2 text-muted">
        <LockIcon size={14} /> SIEM credentials stay in your network
      </p>
      <p className="flex items-center gap-2 text-muted">
        <ServerIcon size={14} /> Allow-listed jobs only — no shell commands
      </p>
    </div>
  </CardShell>
);

const IdentityVisual = (
  <CardShell accent="var(--danger)">
    <div className="border-b border-default px-4 py-2 text-sm font-semibold">Workspace security</div>
    <div className="space-y-2 px-4 py-3 text-sm">
      {[
        [KeyIcon, 'SAML single sign-on enforced'],
        [PeopleIcon, 'SCIM provisioning active'],
        [ShieldCheckIcon, 'MFA required for all members'],
        [IssueOpenedIcon, 'Audit log: 1,204 events this month'],
      ].map(([I, text]) => {
        const Ico = I as Icon;
        return (
          <p key={text as string} className="flex items-center gap-2">
            <Ico size={14} className="text-muted" /> {text as string}
          </p>
        );
      })}
    </div>
  </CardShell>
);

const CAPABILITIES = [
  ['3', 'query languages: Cortex XQL, Splunk SPL, Microsoft KQL'],
  ['2', 'rule formats indexed on every push: sep.detection/v1 and Sigma'],
  ['0', 'production deployments without human approval and tenant policy'],
  ['100%', 'of tenant data isolated by row-level security in the database'],
];

function SectionHeading({
  eyebrow,
  title,
  children,
}: {
  eyebrow: string;
  title: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div data-reveal className="mx-auto mb-12 max-w-3xl text-center md:mb-16">
      <Eyebrow>{eyebrow}</Eyebrow>
      <h2 className="cine-text-glow mt-6 text-4xl font-black leading-[1.05] tracking-tighter md:text-6xl">
        {title}
      </h2>
      {children && <p className="mt-5 text-lg text-muted">{children}</p>}
    </div>
  );
}

/** Full-height hero: aurora, grid, giant "SEP", glowing headline, magnetic CTAs, tilted marquee. */
function Hero({ primary }: { primary: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  const giantRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!ref.current || reducedMotion()) return;
    const ctx = gsap.context(() => {
      gsap.from('[data-hero]', {
        y: 40,
        opacity: 0,
        duration: 1,
        stagger: 0.12,
        ease: 'power3.out',
        delay: 0.1,
      });
      gsap.from(giantRef.current, { y: '12vh', opacity: 0, scale: 0.9, duration: 1.6, ease: 'power2.out' });
      gsap.to(giantRef.current, {
        y: '-14vh',
        ease: 'none',
        scrollTrigger: { trigger: ref.current, start: 'top top', end: 'bottom top', scrub: 1 },
      });
    }, ref);
    return () => ctx.revert();
  }, []);
  return (
    <section ref={ref} className="relative flex min-h-[calc(100dvh-72px)] flex-col overflow-hidden">
      <CinematicBackdrop className="top-[40%]" />
      <div
        ref={giantRef}
        aria-hidden
        className="cine-giant pointer-events-none absolute bottom-[4vh] left-1/2 z-0 -translate-x-1/2 select-none whitespace-nowrap"
      >
        SEP
      </div>
      <div className="relative z-10 mx-auto flex w-full max-w-6xl flex-1 flex-col items-center justify-center px-6 pb-28 pt-10 text-center md:pb-36">
        <h1
          data-hero
          className="cine-text-glow text-[44px] font-black leading-[0.98] tracking-tighter sm:text-6xl md:text-7xl xl:text-[92px]"
        >
          Detection engineering,
          <br />
          <span className="cine-text-brand">run like software</span>
        </h1>
        <p data-hero className="mx-auto mt-6 max-w-2xl text-lg text-muted md:text-xl">
          Keep detections in Git, review them in pull requests, validate them against MITRE ATT&CK, convert
          queries between SIEMs and ship them with approvals — on one multi-tenant platform.
        </p>
        <div data-hero className="mt-9 flex flex-wrap items-center justify-center gap-4">
          {primary}
          <MagneticPill
            to="/pricing"
            className="px-8 py-4 text-sm font-semibold text-fg md:px-10 md:py-5 md:text-base"
          >
            Compare plans
          </MagneticPill>
        </div>
        <p data-hero className="mt-6 font-mono text-xs uppercase tracking-[0.18em] text-muted">
          Community plan free forever · Team plan 14-day trial
        </p>
      </div>
      <Marquee tilt="right" className="absolute bottom-10 left-0" />
    </section>
  );
}

function FounderQuote() {
  return (
    <section aria-labelledby="founder-quote" className="container-app py-16 md:py-24">
      <div data-reveal className="cine-glass relative overflow-hidden rounded-[32px]">
        <div
          aria-hidden
          className="cine-aurora pointer-events-none absolute -right-1/4 -top-1/2 h-[140%] w-[80%] rounded-full blur-[80px]"
        />
        <div className="relative grid lg:grid-cols-[1.6fr_1fr] lg:divide-x lg:divide-default/60">
          <figure className="p-8 md:p-14">
            <div
              aria-hidden
              className="cine-glass cine-glass-primary flex h-16 w-16 items-center justify-center rounded-2xl text-brand-fg"
            >
              <svg width="30" height="26" viewBox="0 0 30 26" fill="currentColor">
                <path d="M0 26V15.4C0 6.9 4.6 1.8 13 0l1.4 3.6C9.6 5 7.2 7.8 7 12h6v14H0Zm16 0V15.4C16 6.9 20.6 1.8 29 0l1 3.6C25.6 5 23.2 7.8 23 12h6v14H16Z" />
              </svg>
            </div>
            <blockquote
              id="founder-quote"
              className="mt-10 text-2xl font-bold leading-snug tracking-tight text-fg md:text-[34px] md:leading-[1.2]"
            >
              Detection engineers deserve the same discipline software teams take for granted: every rule
              reviewed, versioned and tested, and nothing reaching production without a human saying yes. That
              is why I built SEP.
            </blockquote>
            <figcaption className="mt-10 flex items-center gap-4">
              <picture>
                <source srcSet="/team/nijat-mansimov.webp" type="image/webp" />
                <img
                  src="/team/nijat-mansimov.jpg"
                  alt="Nijat Mansimov"
                  width={64}
                  height={64}
                  loading="lazy"
                  className="h-16 w-16 rounded-full object-cover ring-2 ring-brand ring-offset-2 ring-offset-canvas grayscale"
                />
              </picture>
              <div>
                <p className="text-lg font-semibold">Nijat Mansimov</p>
                <p className="text-muted">Founder, Security Engineering Platform</p>
              </div>
            </figcaption>
          </figure>
          <div className="grid divide-y divide-default/60 border-t border-default/60 lg:border-t-0">
            {[
              ['14', 'MITRE ATT&CK tactics in the coverage matrix, updated on every push'],
              ['0', 'SIEM credentials leave your network when you deploy through the connector agent'],
            ].map(([n, label]) => (
              <div key={label} className="flex flex-col justify-center p-8 md:p-12">
                <p className="cine-text-brand font-mono text-6xl font-bold">{n}</p>
                <p className="mt-3 max-w-xs font-mono text-sm text-muted">{label}</p>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

export function LandingPage() {
  const { status, signUp } = useAuth();
  const start = () => void signUp('/dashboard');
  const authed = status === 'authenticated';
  const rootRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  useScrollReveal(rootRef);
  useEffect(() => {
    if (!previewRef.current || reducedMotion()) return;
    const ctx = gsap.context(() => {
      gsap.fromTo(
        previewRef.current,
        { rotationX: 18, y: 80, scale: 0.94, opacity: 0.4, transformPerspective: 1400 },
        {
          rotationX: 0,
          y: 0,
          scale: 1,
          opacity: 1,
          ease: 'power2.out',
          scrollTrigger: { trigger: previewRef.current, start: 'top 95%', end: 'top 35%', scrub: 1 },
        },
      );
    }, previewRef);
    return () => ctx.revert();
  }, []);

  const heroCta = (
    <MagneticPill
      primary
      {...(authed ? { to: '/dashboard' } : { onClick: start })}
      className="group gap-3 px-8 py-4 text-sm font-semibold text-fg md:px-10 md:py-5 md:text-base"
    >
      <RocketIcon size={20} className="text-brand-fg" />
      {authed ? 'Open your dashboard' : 'Start for free'}
      <ArrowRightIcon size={16} className="text-muted transition-transform group-hover:translate-x-1" />
    </MagneticPill>
  );

  return (
    <PublicPage
      cinematic
      footer={
        <CinematicFooter
          primary={
            authed
              ? { label: 'Open your dashboard', to: '/dashboard' }
              : { label: 'Start for free', onClick: start }
          }
        />
      }
    >
      <div ref={rootRef}>
        <Hero primary={heroCta} />

        <section className="relative px-4 pb-16 pt-8 md:px-6 md:pb-24">
          <div
            aria-hidden
            className="cine-aurora pointer-events-none absolute left-1/2 top-1/3 h-[50%] w-[70%] -translate-x-1/2 rounded-full blur-[100px]"
          />
          <div ref={previewRef} className="relative">
            <AppPreview />
          </div>
        </section>

        <section className="container-app py-16 md:py-24">
          <SectionHeading eyebrow="The platform" title="Everything your detections need, in one place">
            From the first draft to production: version control, review, validation, conversion and approved
            deployments.
          </SectionHeading>
          <div className="grid gap-5 md:grid-cols-6">
            <FeatureCard
              id="detections-as-code"
              className="md:col-span-3"
              visual={PrVisual}
              title="Detections as code"
              subtitle="Git repositories, pull requests and code review for rules"
            >
              Clone over HTTPS or SSH, protect branches, require approvals and discuss changes in issues —
              RBAC follows your workspace roles.
            </FeatureCard>
            <FeatureCard
              id="validation"
              className="md:col-span-3"
              visual={CoverageVisual}
              title="Validation & ATT&CK coverage"
              subtitle="Every push is indexed, validated and mapped"
            >
              Schema, MITRE ATT&CK and query-syntax checks run automatically; the coverage matrix shows what
              you detect and where the gaps are.
            </FeatureCard>
            <FeatureCard
              id="conversion"
              className="md:col-span-2"
              visual={ConversionVisual}
              title="Query conversion"
              subtitle="XQL, SPL and KQL — deterministic first"
            />
            <FeatureCard
              id="deployments"
              className="md:col-span-2"
              visual={DeploymentVisual}
              title="Approval-gated deployments"
              subtitle="Ship rules to your SIEM with a full audit trail"
            />
            <FeatureCard
              id="connector"
              className="md:col-span-2"
              visual={ConnectorVisual}
              title="Connector agent"
              subtitle="Deploy into private networks over mTLS"
            />
            <FeatureCard
              id="enterprise"
              className="md:col-span-3"
              visual={IdentityVisual}
              title="Enterprise identity"
              subtitle="SSO, SCIM, MFA policies, service accounts and audit"
            />
            <div className="grid gap-5 sm:grid-cols-2 md:col-span-3">
              {CAPABILITIES.map(([n, text]) => (
                <div
                  key={text}
                  data-reveal
                  className="cine-glass cine-glass-hover flex flex-col justify-end rounded-[28px] p-6 md:p-7"
                >
                  <p className="cine-text-brand font-mono text-5xl font-bold md:text-6xl">{n}</p>
                  <p className="mt-3 font-mono text-sm text-muted">{text}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <div className="relative overflow-hidden py-10">
          <Marquee
            items={[
              'Cortex XSIAM',
              'Splunk',
              'Microsoft KQL',
              'Sigma',
              'MITRE ATT&CK',
              'Git over SSH & HTTPS',
            ]}
          />
        </div>

        <FounderQuote />
      </div>
    </PublicPage>
  );
}
