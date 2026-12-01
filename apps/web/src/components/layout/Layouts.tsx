import {
  BookIcon,
  CodeIcon,
  GearIcon,
  GitPullRequestIcon,
  GraphIcon,
  HomeIcon,
  IssueOpenedIcon,
  LockIcon,
  OrganizationIcon,
  PeopleIcon,
  PlugIcon,
  RepoIcon,
  RocketIcon,
  ServerIcon,
  ShieldCheckIcon,
  SyncIcon,
  TagIcon,
} from '@primer/octicons-react';
import { useEffect, type ReactNode } from 'react';
import { Link, Navigate, Outlet, useLocation, useParams } from 'react-router';
import { Blankslate, ErrorState, PageSpinner } from '@/components/ui/Feedback';
import { UnderlineNav, type NavItem } from '@/components/ui/Navigation';
import { ButtonLink } from '@/components/ui/Button';
import { useAuth } from '@/lib/auth/AuthProvider';
import { useWorkspace } from '@/lib/workspace';
import { useRepository } from '@/features/repository/useRepository';
import { AppFooter, AppHeader } from './AppHeader';

/** Signed-in area: redirects anonymous visitors to sign in (keeping the target). */
export function RequireAuth({ children }: { children: ReactNode }) {
  const { status, me, signIn } = useAuth();
  const location = useLocation();
  const target = location.pathname + location.search;
  useEffect(() => {
    if (status === 'anonymous') void signIn(target);
  }, [status, signIn, target]);
  if (status === 'loading') return <PageSpinner label="Signing you in…" />;
  if (status === 'anonymous') return <PageSpinner label="Redirecting to sign in…" />;
  if (!me) return <PageSpinner />;
  return <>{children}</>;
}

export function AppFrame({ header, children }: { header: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded-md focus:bg-surface focus:px-3 focus:py-2"
      >
        Skip to content
      </a>
      {header}
      <main id="main" className="flex-1">
        {children}
      </main>
      <AppFooter />
    </div>
  );
}

/** Pages with only the global header (dashboard, notifications, user settings). */
export function AppLayout({ title }: { title?: string }) {
  return (
    <RequireAuth>
      <AppFrame header={<AppHeader context={title} />}>
        <Outlet />
      </AppFrame>
    </RequireAuth>
  );
}

function ownerNav(owner: string, canAdmin: boolean): NavItem[] {
  const base = `/${owner}`;
  return [
    { to: base, label: 'Overview', icon: HomeIcon, end: true },
    { to: `${base}/repositories`, label: 'Repositories', icon: RepoIcon },
    { to: `${base}/rules`, label: 'Rules', icon: ShieldCheckIcon },
    { to: `${base}/coverage`, label: 'Coverage', icon: GraphIcon },
    { to: `${base}/conversions`, label: 'Conversions', icon: SyncIcon },
    { to: `${base}/deployments`, label: 'Deployments', icon: RocketIcon },
    { to: `${base}/integrations`, label: 'Integrations', icon: PlugIcon },
    { to: `${base}/connectors`, label: 'Connectors', icon: ServerIcon },
    { to: `${base}/teams`, label: 'Teams', icon: PeopleIcon },
    { to: `${base}/people`, label: 'People', icon: OrganizationIcon },
    { to: `${base}/settings`, label: 'Settings', icon: GearIcon, hidden: !canAdmin },
  ];
}

/** Workspace area (`/:owner/...`). */
export function WorkspaceLayout() {
  const { owner = '' } = useParams();
  const { workspace, isPending, error } = useWorkspace();
  const canAdmin =
    !!workspace && (workspace.can('tenant.settings.manage') || workspace.can('tenant.members.manage'));
  const context = (
    <span className="inline-flex items-center gap-2">
      <Link to={`/${owner}`} className="hover:underline">
        {workspace?.tenant.name ?? owner}
      </Link>
    </span>
  );
  return (
    <RequireAuth>
      <AppFrame
        header={
          <AppHeader
            context={context}
            nav={<UnderlineNav label="Workspace" items={ownerNav(owner, canAdmin)} className="pb-2" />}
          />
        }
      >
        {isPending ? (
          <PageSpinner />
        ) : error ? (
          <div className="container-app py-8">
            <ErrorState error={error} />
          </div>
        ) : !workspace ? (
          <div className="container-app py-8">
            <Blankslate
              icon={LockIcon}
              title={`Workspace “${owner}” not found`}
              action={<ButtonLink to="/dashboard">Back to dashboard</ButtonLink>}
            >
              It does not exist or you are not a member. Public repositories are reachable by their URL.
            </Blankslate>
          </div>
        ) : (
          <Outlet context={workspace} />
        )}
      </AppFrame>
    </RequireAuth>
  );
}

function repoNav(owner: string, repo: string, canAdmin: boolean): NavItem[] {
  const base = `/${owner}/${repo}`;
  return [
    {
      to: base,
      label: 'Code',
      icon: CodeIcon,
      end: true,
      activeFor: ['tree', 'blob', 'commit', 'commits', 'branches', 'tags', 'new', 'upload', 'edit', 'delete'],
    },
    { to: `${base}/rules`, label: 'Rules', icon: ShieldCheckIcon },
    { to: `${base}/pulls`, label: 'Pull requests', icon: GitPullRequestIcon },
    { to: `${base}/issues`, label: 'Issues', icon: IssueOpenedIcon },
    { to: `${base}/releases`, label: 'Releases', icon: TagIcon },
    { to: `${base}/wiki`, label: 'Wiki', icon: BookIcon },
    { to: `${base}/settings`, label: 'Settings', icon: GearIcon, hidden: !canAdmin },
  ];
}

/** Repository area (`/:owner/:repo/...`). */
export function RepositoryLayout() {
  const { owner = '', repo = '' } = useParams();
  const ctx = useRepository(owner, repo);
  const context = (
    <span className="inline-flex min-w-0 items-center gap-1">
      <Link to={`/${owner}`} className="truncate font-normal hover:underline">
        {owner}
      </Link>
      <span className="text-muted">/</span>
      <Link to={`/${owner}/${repo}`} className="truncate hover:underline">
        {repo}
      </Link>
    </span>
  );
  return (
    <RequireAuth>
      <AppFrame
        header={
          <AppHeader
            context={context}
            nav={
              <UnderlineNav label="Repository" items={repoNav(owner, repo, ctx.canAdmin)} className="pb-2" />
            }
          />
        }
      >
        {ctx.isPending ? (
          <PageSpinner />
        ) : ctx.error ? (
          <div className="container-app py-8">
            {ctx.notFound ? (
              <Blankslate
                icon={RepoIcon}
                title="Repository not found"
                action={<ButtonLink to="/dashboard">Back to dashboard</ButtonLink>}
              >
                It does not exist, or you do not have access to it.
              </Blankslate>
            ) : (
              <ErrorState error={ctx.error} />
            )}
          </div>
        ) : ctx.repository ? (
          <Outlet context={ctx} />
        ) : null}
      </AppFrame>
    </RequireAuth>
  );
}

export function NotFoundPage() {
  return (
    <div className="container-app py-20">
      <Blankslate title="Page not found" action={<ButtonLink to="/">Go home</ButtonLink>}>
        The page you are looking for does not exist.
      </Blankslate>
    </div>
  );
}

export const RedirectTo = ({ to }: { to: string }) => <Navigate to={to} replace />;
