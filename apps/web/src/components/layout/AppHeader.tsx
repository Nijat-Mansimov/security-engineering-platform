import * as RDialog from '@radix-ui/react-dialog';
import {
  BellIcon,
  DeviceDesktopIcon,
  GearIcon,
  HomeIcon,
  KeyIcon,
  MoonIcon,
  OrganizationIcon,
  PlusIcon,
  RepoIcon,
  SearchIcon,
  ShieldLockIcon,
  SignOutIcon,
  SunIcon,
  SyncIcon,
  ThreeBarsIcon,
  XIcon,
  RocketIcon,
  PersonIcon,
  ShieldCheckIcon,
} from '@primer/octicons-react';
import { useQuery } from '@tanstack/react-query';
import { clsx } from 'clsx';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, useNavigate, useParams } from 'react-router';
import { Avatar } from '@/components/ui/Display';
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from '@/components/ui/Overlay';
import { useAuth } from '@/lib/auth/AuthProvider';
import { useTheme, type ThemePreference } from '@/lib/theme/ThemeProvider';
import { useMyWorkspaces } from '@/lib/workspace';
import { LogoLockup, LogoMark } from './Logo';
import { usePlatformAccess } from '@/features/platform/access';

const headerIconBtn =
  'relative inline-flex h-8 w-8 items-center justify-center rounded-md border border-default text-muted hover:bg-subtle hover:text-fg';

function useUnreadNotifications() {
  const { api, status } = useAuth();
  return useQuery({
    queryKey: ['notifications', 'unread-count'],
    enabled: status === 'authenticated',
    refetchInterval: 60_000,
    queryFn: async () => {
      const page = await api.listNotifications({ limit: 50 });
      return page.items.filter((n) => !n.read).length;
    },
  });
}

function GlobalSearch() {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const navigate = useNavigate();
  const { owner } = useParams();
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable;
      if (e.key === '/' && !typing) {
        e.preventDefault();
        setOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  type Scope = 'repositories' | 'users' | 'rules' | 'workspace';
  const [active, setActive] = useState(0);
  const go = (scope: Scope) => {
    const query = q.trim() ? `?q=${encodeURIComponent(q.trim())}` : '';
    setOpen(false);
    setQ('');
    navigate(
      scope === 'workspace' && owner
        ? `/${owner}/rules${query}`
        : `/search/${scope === 'workspace' ? 'rules' : scope}${query}`,
    );
  };
  const targets: { scope: Scope; icon: typeof SearchIcon; text: ReactNode }[] = [
    { scope: 'repositories', icon: RepoIcon, text: 'in repositories' },
    { scope: 'users', icon: PersonIcon, text: 'in people' },
    ...(owner
      ? [
          {
            scope: 'workspace' as const,
            icon: OrganizationIcon,
            text: (
              <>
                in <span className="font-mono">{owner}</span> rules
              </>
            ),
          },
        ]
      : []),
    { scope: 'rules', icon: ShieldCheckIcon, text: 'in public rules' },
  ];

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="hidden h-8 w-64 items-center gap-2 rounded-md border border-default px-2 text-left text-sm text-muted hover:border-faint md:flex"
      >
        <SearchIcon size={16} />
        <span className="flex-1">
          Type <kbd className="kbd">/</kbd> to search
        </span>
      </button>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={clsx(headerIconBtn, 'md:hidden')}
        aria-label="Search"
      >
        <SearchIcon size={16} />
      </button>
      <RDialog.Root open={open} onOpenChange={setOpen}>
        <RDialog.Portal>
          <RDialog.Overlay className="fixed inset-0 z-50 bg-black/35" />
          <RDialog.Content
            onOpenAutoFocus={(e) => {
              e.preventDefault();
              inputRef.current?.focus();
            }}
            className="fixed left-1/2 top-3 z-50 w-[calc(100vw-24px)] max-w-[680px] -translate-x-1/2 rounded-xl border border-default bg-overlay shadow-overlay"
          >
            <RDialog.Title className="sr-only">Search</RDialog.Title>
            <RDialog.Description className="sr-only">
              Search repositories, people and detection rules
            </RDialog.Description>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                go(targets[active]?.scope ?? 'repositories');
              }}
              className="flex items-center gap-2 border-b border-default px-3"
            >
              <SearchIcon size={16} className="text-muted" />
              <input
                ref={inputRef}
                value={q}
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setActive((a) => (a + 1) % targets.length);
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setActive((a) => (a - 1 + targets.length) % targets.length);
                  }
                }}
                placeholder="Search repositories, people and rules…"
                aria-label="Search"
                className="h-12 flex-1 bg-transparent text-[15px] outline-none placeholder:text-faint"
              />
              <kbd className="kbd">esc</kbd>
            </form>
            <ul className="p-2 text-sm" role="listbox" aria-label="Search in">
              {targets.map((t, i) => {
                const I = t.icon;
                return (
                  <li key={t.scope} role="option" aria-selected={i === active}>
                    <button
                      type="button"
                      onMouseEnter={() => setActive(i)}
                      onClick={() => go(t.scope)}
                      className={clsx(
                        'flex w-full items-center gap-2 rounded-md px-2 py-2 text-left',
                        i === active && 'bg-subtle',
                      )}
                    >
                      <I size={16} className="text-muted" />
                      <span className="min-w-0 truncate">
                        {q.trim() ? <strong className="font-semibold">{q.trim()}</strong> : 'Search'} {t.text}
                      </span>
                      {i === active && <kbd className="kbd ml-auto">↵</kbd>}
                    </button>
                  </li>
                );
              })}
            </ul>
          </RDialog.Content>
        </RDialog.Portal>
      </RDialog.Root>
    </>
  );
}

function ThemeMenuItems() {
  const { preference, setPreference } = useTheme();
  const options: { value: ThemePreference; label: string; icon: typeof SunIcon }[] = [
    { value: 'system', label: 'System', icon: DeviceDesktopIcon },
    { value: 'light', label: 'Light', icon: SunIcon },
    { value: 'dark', label: 'Dark', icon: MoonIcon },
  ];
  return (
    <>
      <MenuLabel>Theme</MenuLabel>
      {options.map((o) => (
        <MenuItem key={o.value} icon={o.icon} onSelect={() => setPreference(o.value)}>
          {o.label} {preference === o.value && <span className="ml-1 text-brand-fg">✓</span>}
        </MenuItem>
      ))}
    </>
  );
}

function GlobalDrawer({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const workspaces = useMyWorkspaces();
  const link = (to: string, icon: typeof HomeIcon, label: string) => {
    const I = icon;
    return (
      <NavLink
        to={to}
        onClick={() => onOpenChange(false)}
        className={({ isActive }) =>
          clsx(
            'flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-subtle',
            isActive && 'bg-subtle font-semibold',
          )
        }
      >
        <I size={16} className="text-muted" />
        {label}
      </NavLink>
    );
  };
  return (
    <RDialog.Root open={open} onOpenChange={onOpenChange}>
      <RDialog.Portal>
        <RDialog.Overlay className="fixed inset-0 z-50 bg-black/40" />
        <RDialog.Content className="fixed inset-y-0 left-0 z-50 flex w-[320px] max-w-[85vw] flex-col gap-4 overflow-y-auto rounded-r-xl border-r border-default bg-overlay p-4 shadow-overlay">
          <div className="flex items-center justify-between">
            <LogoLockup size={28} />
            <RDialog.Close
              aria-label="Close navigation"
              className="rounded-md p-1 text-muted hover:bg-subtle"
            >
              <XIcon size={16} />
            </RDialog.Close>
          </div>
          <RDialog.Title className="sr-only">Navigation</RDialog.Title>
          <RDialog.Description className="sr-only">Main navigation and workspaces</RDialog.Description>
          <nav className="space-y-0.5">
            {link('/dashboard', HomeIcon, 'Home')}
            {link('/notifications', BellIcon, 'Notifications')}
            {link('/search/repositories', SearchIcon, 'Explore repositories & people')}
            {link('/search/rules', ShieldCheckIcon, 'Public rules')}
          </nav>
          <div className="border-t border-default pt-3">
            <h3 className="mb-1 px-2 text-xs font-semibold text-muted">Workspaces</h3>
            <nav className="space-y-0.5">
              {workspaces.map((m) => (
                <NavLink
                  key={m.tenant.id}
                  to={`/${m.tenant.slug}`}
                  onClick={() => onOpenChange(false)}
                  className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-subtle"
                >
                  <Avatar name={m.tenant.name} size={20} square />
                  <span className="truncate">{m.tenant.name}</span>
                  {m.tenant.kind === 'INDIVIDUAL' && (
                    <span className="ml-auto text-xs text-muted">personal</span>
                  )}
                </NavLink>
              ))}
              {link('/new/workspace', PlusIcon, 'New workspace')}
            </nav>
          </div>
          <div className="mt-auto border-t border-default pt-3">
            <nav className="space-y-0.5">{link('/settings/profile', GearIcon, 'Settings')}</nav>
          </div>
        </RDialog.Content>
      </RDialog.Portal>
    </RDialog.Root>
  );
}

export function AppHeader({ context, nav }: { context?: ReactNode; nav?: ReactNode }) {
  const { me, signOut } = useAuth();
  const { owner } = useParams();
  const navigate = useNavigate();
  const [drawer, setDrawer] = useState(false);
  const unread = useUnreadNotifications().data ?? 0;
  const isOperator = usePlatformAccess().isSuccess;
  const name = me?.displayName || me?.username || '';

  return (
    <header className="border-b border-default bg-header text-header-fg">
      <div className="flex h-16 items-center gap-3 px-4 md:px-5">
        <button
          type="button"
          className={headerIconBtn}
          aria-label="Open navigation"
          onClick={() => setDrawer(true)}
        >
          <ThreeBarsIcon size={16} />
        </button>
        <Link to="/dashboard" aria-label="Home" className="shrink-0">
          <LogoMark size={32} />
        </Link>
        <div className="min-w-0 flex-1 truncate text-sm font-semibold">{context}</div>
        <GlobalSearch />
        <div className="mx-1 hidden h-5 w-px bg-default md:block" />
        <Menu>
          <MenuTrigger className={clsx(headerIconBtn, 'w-auto gap-1 px-2')} aria-label="Create new…">
            <PlusIcon size={16} />
            <span className="text-[10px]">▾</span>
          </MenuTrigger>
          <MenuContent>
            <MenuItem icon={RepoIcon} onSelect={() => navigate(owner ? `/${owner}/new` : '/new/repository')}>
              New repository
            </MenuItem>
            <MenuItem
              icon={SyncIcon}
              onSelect={() => navigate(owner ? `/${owner}/conversions/new` : '/new/conversion')}
            >
              New conversion
            </MenuItem>
            {owner && (
              <MenuItem icon={RocketIcon} onSelect={() => navigate(`/${owner}/deployments/new`)}>
                New deployment
              </MenuItem>
            )}
            <MenuSeparator />
            <MenuItem icon={OrganizationIcon} onSelect={() => navigate('/new/workspace')}>
              New workspace
            </MenuItem>
          </MenuContent>
        </Menu>
        <Link
          to="/notifications"
          className={headerIconBtn}
          aria-label={unread ? `Notifications (${unread} unread)` : 'Notifications'}
        >
          <BellIcon size={16} />
          {unread > 0 && (
            <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full border-2 border-header bg-brand" />
          )}
        </Link>
        <Menu>
          <MenuTrigger aria-label="Open user menu" className="rounded-full">
            <Avatar name={name} size={32} />
          </MenuTrigger>
          <MenuContent className="w-64">
            <div className="flex items-center gap-2 px-2 py-2">
              <Avatar name={name} size={32} />
              <div className="min-w-0">
                <p className="truncate font-semibold">{me?.username}</p>
                <p className="truncate text-xs text-muted">{me?.displayName ?? me?.email}</p>
              </div>
            </div>
            <MenuSeparator />
            <MenuItem icon={HomeIcon} onSelect={() => navigate('/dashboard')}>
              Dashboard
            </MenuItem>
            <MenuItem
              icon={PersonIcon}
              onSelect={() => navigate(me ? `/users/${me.username}` : '/settings/profile')}
            >
              Your profile
            </MenuItem>
            <MenuItem icon={GearIcon} onSelect={() => navigate('/settings/profile')}>
              Settings
            </MenuItem>
            <MenuItem icon={KeyIcon} onSelect={() => navigate('/settings/tokens')}>
              Git tokens
            </MenuItem>
            <MenuItem icon={ShieldLockIcon} onSelect={() => navigate('/settings/sessions')}>
              Sessions
            </MenuItem>
            {isOperator && (
              <MenuItem icon={GearIcon} onSelect={() => navigate('/_platform')}>
                Operator console
              </MenuItem>
            )}
            <MenuSeparator />
            <ThemeMenuItems />
            <MenuSeparator />
            <MenuItem icon={SignOutIcon} onSelect={() => void signOut()}>
              Sign out
            </MenuItem>
          </MenuContent>
        </Menu>
      </div>
      {nav && <div className="px-4 md:px-5">{nav}</div>}
      <GlobalDrawer open={drawer} onOpenChange={setDrawer} />
    </header>
  );
}

export function AppFooter() {
  return (
    <footer className="mt-auto border-t border-default py-6 text-xs text-muted">
      <div className="container-app flex flex-wrap items-center justify-center gap-x-5 gap-y-2">
        <span className="inline-flex items-center gap-1.5">
          <LogoMark size={18} /> © {new Date().getFullYear()} Security Engineering Platform
        </span>
        <Link to="/security" className="hover:text-brand-fg">
          Security
        </Link>
        <Link to="/pricing" className="hover:text-brand-fg">
          Pricing
        </Link>
        <Link to="/search/rules" className="hover:text-brand-fg">
          Public rules
        </Link>
      </div>
    </footer>
  );
}
