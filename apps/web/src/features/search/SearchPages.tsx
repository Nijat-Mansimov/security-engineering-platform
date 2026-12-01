import {
  CalendarIcon,
  GlobeIcon,
  LockIcon,
  PersonIcon,
  RepoIcon,
  SearchIcon,
  ShieldCheckIcon,
} from '@primer/octicons-react';
import { useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { Link, NavLink, useParams, useSearchParams } from 'react-router';
import { clsx } from 'clsx';
import { AppHeader } from '@/components/layout/AppHeader';
import { AppFrame, RequireAuth } from '@/components/layout/Layouts';
import { Button } from '@/components/ui/Button';
import { Avatar, Box, Label, RelativeTime } from '@/components/ui/Display';
import { Blankslate, ErrorState, SkeletonRows } from '@/components/ui/Feedback';
import { SearchInput } from '@/components/ui/Form';
import { LoadMore } from '@/components/ui/Navigation';
import type { RepositoryDto } from '@/lib/api/types';
import { useAuth } from '@/lib/auth/AuthProvider';
import { formatDate } from '@/lib/format';
import { useCursorList } from '@/lib/useCursorList';
import { ContributionsSection } from './Contributions';

/* ---------------------------------- Shell --------------------------------- */

const TABS = [
  { to: '/search/repositories', label: 'Repositories', icon: RepoIcon },
  { to: '/search/users', label: 'Users', icon: PersonIcon },
  { to: '/search/rules', label: 'Public rules', icon: ShieldCheckIcon },
] as const;

/** Tabs shared by the repository, user and public-rule search pages; keeps the query. */
export function SearchTabs() {
  const [params] = useSearchParams();
  const q = params.get('q');
  return (
    <nav aria-label="Search type" className="flex gap-1 overflow-x-auto border-b border-default">
      {TABS.map(({ to, label, icon: I }) => (
        <NavLink
          key={to}
          to={q ? `${to}?q=${encodeURIComponent(q)}` : to}
          className={({ isActive }) =>
            clsx(
              '-mb-px inline-flex items-center gap-2 border-b-2 px-3 py-2 text-sm',
              isActive
                ? 'border-accent font-semibold text-fg'
                : 'border-transparent text-muted hover:text-fg',
            )
          }
        >
          <I size={16} /> {label}
        </NavLink>
      ))}
    </nav>
  );
}

function SearchShell({ title, children }: { title: string; children: ReactNode }) {
  return (
    <RequireAuth>
      <AppFrame header={<AppHeader context="Search" />}>
        <div className="container-app py-6">
          <h1 className="mb-4 flex items-center gap-2 text-2xl font-semibold">
            <SearchIcon size={24} /> {title}
          </h1>
          <SearchTabs />
          <div className="mt-5">{children}</div>
        </div>
      </AppFrame>
    </RequireAuth>
  );
}

function QueryForm({ placeholder, label }: { placeholder: string; label: string }) {
  const [params, setParams] = useSearchParams();
  const [text, setText] = useState(params.get('q') ?? '');
  return (
    <form
      className="mb-4 flex gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        setParams(text.trim() ? { q: text.trim() } : {}, { replace: true });
      }}
    >
      <SearchInput
        className="flex-1"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={placeholder}
        aria-label={label}
        autoFocus
      />
      <Button type="submit" variant="primary">
        Search
      </Button>
    </form>
  );
}

/* ------------------------------- Repositories ----------------------------- */

export function RepositoryResult({ repo }: { repo: RepositoryDto }) {
  return (
    <div className="box-row flex items-start gap-3">
      <RepoIcon size={16} className="mt-1 text-muted" />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <Link to={`/${repo.owner}/${repo.name}`} className="font-semibold text-brand-fg hover:underline">
            {repo.owner}/{repo.name}
          </Link>
          <Label tone={repo.visibility === 'PUBLIC' ? 'neutral' : 'warning'}>
            {repo.visibility === 'PUBLIC' ? (
              <span className="inline-flex items-center gap-1">
                <GlobeIcon size={12} /> Public
              </span>
            ) : (
              <span className="inline-flex items-center gap-1">
                <LockIcon size={12} /> Private
              </span>
            )}
          </Label>
          {repo.status === 'ARCHIVED' && <Label tone="warning">Archived</Label>}
        </div>
        {repo.description && <p className="mt-1 text-sm text-muted">{repo.description}</p>}
        <p className="mt-1 text-xs text-muted">
          Updated <RelativeTime iso={repo.updatedAt} />
        </p>
      </div>
    </div>
  );
}

/** `/search/repositories?q=` — public repositories and your own personal ones. */
export function SearchRepositoriesPage() {
  const { api } = useAuth();
  const [params] = useSearchParams();
  const q = params.get('q') ?? '';
  const list = useCursorList(['search-repositories', q], (cursor) =>
    api.searchRepositories({ q: q || undefined, limit: 30, cursor }),
  );
  return (
    <SearchShell title="Search">
      <QueryForm
        placeholder="Search repositories by name, owner or description…"
        label="Search repositories"
      />
      <p className="mb-3 text-xs text-muted">
        Public repositories across the platform and your personal repositories. Private repositories of team
        workspaces are listed in each workspace.
      </p>
      {list.isPending ? (
        <SkeletonRows rows={6} />
      ) : list.error ? (
        <ErrorState error={list.error} />
      ) : list.items.length === 0 ? (
        <Box>
          <Blankslate icon={RepoIcon} title="No repositories found">
            {q ? 'Try another search term.' : 'No public repositories yet.'}
          </Blankslate>
        </Box>
      ) : (
        <Box>
          {list.items.map((r) => (
            <RepositoryResult key={r.id} repo={r} />
          ))}
        </Box>
      )}
      <LoadMore {...list.loadMore} />
    </SearchShell>
  );
}

/* ---------------------------------- Users --------------------------------- */

/** `/search/users?q=` — people on the platform (no e-mail addresses are shown). */
export function SearchUsersPage() {
  const { api } = useAuth();
  const [params] = useSearchParams();
  const q = params.get('q') ?? '';
  const list = useCursorList(['search-users', q], (cursor) =>
    api.searchUsers({ q: q || undefined, limit: 30, cursor }),
  );
  return (
    <SearchShell title="Search">
      <QueryForm placeholder="Search people by username or name…" label="Search users" />
      {list.isPending ? (
        <SkeletonRows rows={6} />
      ) : list.error ? (
        <ErrorState error={list.error} />
      ) : list.items.length === 0 ? (
        <Box>
          <Blankslate icon={PersonIcon} title="No users found">
            Try another username or name.
          </Blankslate>
        </Box>
      ) : (
        <Box>
          {list.items.map((u) => (
            <Link
              key={u.username}
              to={`/users/${u.username}`}
              className="box-row flex items-center gap-3 hover:bg-subtle"
            >
              <Avatar name={u.username} size={32} />
              <div className="min-w-0">
                <p className="font-semibold">{u.displayName || u.username}</p>
                {u.displayName && <p className="text-sm text-muted">{u.username}</p>}
              </div>
            </Link>
          ))}
        </Box>
      )}
      <LoadMore {...list.loadMore} />
    </SearchShell>
  );
}

/* --------------------------------- Profile -------------------------------- */

/** `/users/:username` — public profile with the user's public repositories. */
export function UserProfilePage() {
  const { api, me } = useAuth();
  const { username = '' } = useParams();
  const profile = useQuery({
    queryKey: ['user-profile', username],
    queryFn: () => api.getUserProfile(username),
  });
  const repos = useCursorList(['user-repositories', username], (cursor) =>
    api.searchRepositories({ owner: username.toLowerCase(), limit: 30, cursor }),
  );
  const own = me?.username === username.toLowerCase();
  return (
    <RequireAuth>
      <AppFrame header={<AppHeader context={username} />}>
        <div className="container-app py-8">
          {profile.isPending ? (
            <SkeletonRows rows={4} />
          ) : profile.error ? (
            <ErrorState error={profile.error} />
          ) : (
            <div className="grid gap-8 md:grid-cols-[260px_1fr]">
              <aside className="space-y-3">
                <Avatar name={profile.data.username} size={160} />
                <div>
                  <h1 className="text-2xl font-semibold">
                    {profile.data.displayName || profile.data.username}
                  </h1>
                  <p className="text-lg text-muted">{profile.data.username}</p>
                </div>
                <p className="flex items-center gap-2 text-sm text-muted">
                  <CalendarIcon size={16} /> Joined {formatDate(profile.data.joinedAt)}
                </p>
                <p className="flex items-center gap-2 text-sm text-muted">
                  <RepoIcon size={16} /> {profile.data.publicRepositories} public repositories
                </p>
                {own && (
                  <Link to="/settings/profile" className="link text-sm">
                    Edit your profile
                  </Link>
                )}
              </aside>
              <div className="min-w-0">
                <ContributionsSection username={profile.data.username} />
                <section className="mt-10">
                  <h2 className="mb-3 text-base font-semibold">
                    {own ? 'Your repositories' : 'Public repositories'}
                  </h2>
                  {repos.isPending ? (
                    <SkeletonRows rows={4} />
                  ) : repos.error ? (
                    <ErrorState error={repos.error} />
                  ) : repos.items.length === 0 ? (
                    <Box>
                      <Blankslate icon={RepoIcon} title="No public repositories">
                        {profile.data.username} has not shared any repositories yet.
                      </Blankslate>
                    </Box>
                  ) : (
                    <Box>
                      {repos.items.map((r) => (
                        <RepositoryResult key={r.id} repo={r} />
                      ))}
                    </Box>
                  )}
                  <LoadMore {...repos.loadMore} />
                </section>
              </div>
            </div>
          )}
        </div>
      </AppFrame>
    </RequireAuth>
  );
}
