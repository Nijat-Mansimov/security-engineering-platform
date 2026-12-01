import { ChevronDownIcon, MoonIcon, SunIcon, ThreeBarsIcon, XIcon } from '@primer/octicons-react';
import * as RPopover from '@radix-ui/react-popover';
import { clsx } from 'clsx';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { Button, ButtonLink } from '@/components/ui/Button';
import { useAuth } from '@/lib/auth/AuthProvider';
import { useTheme } from '@/lib/theme/ThemeProvider';
import { LogoLockup } from './Logo';

const PRODUCT_LINKS = [
  {
    href: '/#detections-as-code',
    title: 'Detections as code',
    text: 'Git repositories, pull requests and review for rules',
  },
  {
    href: '/#validation',
    title: 'Validation & coverage',
    text: 'Automatic checks and MITRE ATT&CK coverage',
  },
  { href: '/#conversion', title: 'Query conversion', text: 'XQL, SPL and KQL — deterministic first' },
  {
    href: '/#deployments',
    title: 'Approval-gated deployments',
    text: 'Ship rules to Splunk and Cortex XSIAM',
  },
  { href: '/#connector', title: 'Connector agent', text: 'Deploy inside private networks over mTLS' },
  { href: '/#enterprise', title: 'Enterprise identity', text: 'SSO, SCIM, service accounts and audit' },
];

function ProductMenu() {
  return (
    <RPopover.Root>
      <RPopover.Trigger className="inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-[15px] hover:text-brand-fg">
        Product <ChevronDownIcon size={14} className="text-muted" />
      </RPopover.Trigger>
      <RPopover.Portal>
        <RPopover.Content
          sideOffset={10}
          align="start"
          className="z-50 grid w-[560px] grid-cols-2 gap-1 rounded-xl border border-default bg-overlay p-3 shadow-overlay"
        >
          {PRODUCT_LINKS.map((l) => (
            <a key={l.href} href={l.href} className="rounded-lg p-3 hover:bg-subtle">
              <p className="font-semibold">{l.title}</p>
              <p className="text-sm text-muted">{l.text}</p>
            </a>
          ))}
        </RPopover.Content>
      </RPopover.Portal>
    </RPopover.Root>
  );
}

function ThemeToggle() {
  const { resolved, setPreference } = useTheme();
  const next = resolved === 'dark' ? 'light' : 'dark';
  const I = resolved === 'dark' ? SunIcon : MoonIcon;
  return (
    <button
      type="button"
      onClick={() => setPreference(next)}
      aria-label={`Switch to ${next} theme`}
      className="inline-flex h-9 w-9 items-center justify-center rounded-md text-muted hover:bg-subtle hover:text-fg"
    >
      <I size={16} />
    </button>
  );
}

export function PublicHeader({ glass = false }: { glass?: boolean }) {
  const { status, signIn, signUp } = useAuth();
  const [open, setOpen] = useState(false);
  const signedIn = status === 'authenticated';
  return (
    <header
      className={clsx(
        'sticky top-0 z-40 border-b',
        glass
          ? 'border-default/50 bg-canvas/55 backdrop-blur-xl backdrop-saturate-150'
          : 'border-default bg-surface/85 backdrop-blur',
      )}
    >
      <div className="container-app flex h-[72px] items-center gap-6">
        <Link to="/" className="inline-flex items-center" aria-label="SEP home">
          <LogoLockup size={32} />
        </Link>
        <nav aria-label="Main" className="hidden items-center gap-2 lg:flex">
          <ProductMenu />
          <Link to="/security" className="rounded-md px-2 py-1.5 text-[15px] hover:text-brand-fg">
            Security
          </Link>
          <Link to="/search/rules" className="rounded-md px-2 py-1.5 text-[15px] hover:text-brand-fg">
            Public rules
          </Link>
          <Link to="/pricing" className="rounded-md px-2 py-1.5 text-[15px] hover:text-brand-fg">
            Pricing
          </Link>
        </nav>
        <div className="ml-auto hidden items-center gap-3 lg:flex">
          <ThemeToggle />
          {signedIn ? (
            glass ? (
              <Link
                to="/dashboard"
                className="cine-glass cine-glass-primary inline-flex h-10 items-center rounded-full px-5 text-[15px] font-semibold"
              >
                Open dashboard
              </Link>
            ) : (
              <ButtonLink to="/dashboard" variant="accent" size="lg">
                Open dashboard
              </ButtonLink>
            )
          ) : (
            <>
              <button
                type="button"
                onClick={() => void signIn('/dashboard')}
                className="px-2 text-[15px] font-medium hover:text-brand-fg"
              >
                Sign in
              </button>
              {glass ? (
                <button
                  type="button"
                  onClick={() => void signUp('/dashboard')}
                  className="cine-glass cine-glass-primary inline-flex h-10 cursor-pointer items-center rounded-full px-5 text-[15px] font-semibold"
                >
                  Sign up
                </button>
              ) : (
                <Button variant="accent" size="lg" onClick={() => void signUp('/dashboard')}>
                  Sign up
                </Button>
              )}
            </>
          )}
        </div>
        <button
          type="button"
          className="ml-auto inline-flex h-9 w-9 items-center justify-center rounded-md border border-default lg:hidden"
          aria-label={open ? 'Close menu' : 'Open menu'}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? <XIcon size={16} /> : <ThreeBarsIcon size={16} />}
        </button>
      </div>
      {open && (
        <div className="border-t border-default bg-surface lg:hidden">
          <nav className="container-app flex flex-col gap-1 py-3" aria-label="Mobile">
            {PRODUCT_LINKS.map((l) => (
              <a
                key={l.href}
                href={l.href}
                onClick={() => setOpen(false)}
                className="rounded-md px-2 py-2 hover:bg-subtle"
              >
                {l.title}
              </a>
            ))}
            <Link to="/security" className="rounded-md px-2 py-2 hover:bg-subtle">
              Security
            </Link>
            <Link to="/pricing" className="rounded-md px-2 py-2 hover:bg-subtle">
              Pricing
            </Link>
            <div className="mt-2 flex gap-2">
              <ThemeToggle />
              <Button variant="accent" block onClick={() => void signIn('/dashboard')}>
                {signedIn ? 'Open dashboard' : 'Sign in'}
              </Button>
            </div>
          </nav>
        </div>
      )}
    </header>
  );
}

const FOOTER = [
  {
    title: 'Product',
    links: [
      ['Detections as code', '/#detections-as-code'],
      ['Validation & coverage', '/#validation'],
      ['Query conversion', '/#conversion'],
      ['Deployments', '/#deployments'],
      ['Connector agent', '/#connector'],
    ],
  },
  {
    title: 'Platform',
    links: [
      ['Enterprise identity', '/#enterprise'],
      ['Security', '/security'],
      ['Pricing', '/pricing'],
      ['Public rules', '/search/rules'],
    ],
  },
  {
    title: 'Get started',
    links: [
      ['Sign in', '/dashboard'],
      ['Create a workspace', '/new/workspace'],
    ],
  },
];

export function PublicFooter() {
  return (
    <footer className="border-t-2 border-brand/60 bg-subtle">
      <div className="container-app py-14">
        <div className="grid gap-10 md:grid-cols-[1.4fr_repeat(3,1fr)]">
          <div>
            <LogoLockup size={36} />
            <p className="mt-4 font-mono text-xs uppercase tracking-[0.18em] text-muted">
              <span className="mr-2 inline-block h-3 w-2 bg-brand align-middle" />
              Detection engineering platform
            </p>
            <p className="mt-3 max-w-xs text-muted">
              Write, review, convert and ship detections — with the controls your security team expects.
            </p>
          </div>
          {FOOTER.map((col) => (
            <div key={col.title}>
              <h3 className="font-mono text-xs uppercase tracking-[0.14em] text-muted">{col.title}</h3>
              <ul className="mt-4 space-y-3">
                {col.links.map(([label, href]) => (
                  <li key={label}>
                    {href!.startsWith('/#') ? (
                      <a href={href} className="font-medium hover:text-brand-fg">
                        {label}
                      </a>
                    ) : (
                      <Link to={href!} className="font-medium hover:text-brand-fg">
                        {label}
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>
      <div className="border-t border-default">
        <div className="container-app flex flex-wrap items-center justify-between gap-3 py-5 font-mono text-xs uppercase tracking-wider text-muted">
          <span>© {new Date().getFullYear()} Security Engineering Platform</span>
          <span>Built for SOC and detection-engineering teams</span>
        </div>
      </div>
    </footer>
  );
}

export function PublicPage({
  children,
  className,
  footer,
  cinematic = false,
}: {
  children: ReactNode;
  className?: string;
  /** Replaces the standard footer (the landing page uses the cinematic one). */
  footer?: ReactNode;
  /** Cinematic design: canvas background and a glass header (needs `components/ui/cinematic`). */
  cinematic?: boolean;
}) {
  return (
    <div
      className={clsx('flex min-h-dvh flex-col', cinematic ? 'cinematic bg-canvas' : 'bg-surface', className)}
    >
      <PublicHeader glass={cinematic} />
      <main id="main" className="flex-1">
        {children}
      </main>
      {footer ?? <PublicFooter />}
    </div>
  );
}
