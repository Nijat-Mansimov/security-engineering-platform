import {
  BellIcon,
  CheckIcon,
  OrganizationIcon,
  PlusIcon,
  RepoIcon,
  RocketIcon,
  SyncIcon,
} from '@primer/octicons-react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { ButtonLink } from '@/components/ui/Button';
import { Avatar, Box, Label, RelativeTime } from '@/components/ui/Display';
import { Blankslate, Skeleton } from '@/components/ui/Feedback';
import { SearchInput } from '@/components/ui/Form';
import { useAuth } from '@/lib/auth/AuthProvider';
import { useMyWorkspaces } from '@/lib/workspace';
import type { ConversionDto, DeploymentDto, RepositoryDto } from '@/lib/api/types';
import { useState } from 'react';
import { ConversionStatusLabel } from '@/features/conversions/status';
import { DeploymentStatusLabel } from '@/features/deployments/status';

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
}

interface WorkspaceData {
  tenantId: string;
  orgId: string;
  slug: string;
  name: string;
  repositories: RepositoryDto[];
  pending: DeploymentDto[];
  conversions: ConversionDto[];
}

/** Aggregates the user's workspaces: repositories, pending approvals, recent conversions. */
function useDashboardData() {
  const { api, me } = useAuth();
  const memberships = useMyWorkspaces();
  return useQuery({
    queryKey: ['dashboard', me?.id, memberships.map((m) => m.tenant.id).join(',')],
    enabled: !!me,
    queryFn: async (): Promise<WorkspaceData[]> =>
      Promise.all(
        memberships.slice(0, 10).map(async (m) => {
          const orgs = await api.listOrganizations(m.tenant.id, { limit: 1 });
          const org = orgs.items[0];
          if (!org)
            return {
              tenantId: m.tenant.id,
              orgId: '',
              slug: m.tenant.slug,
              name: m.tenant.name,
              repositories: [],
              pending: [],
              conversions: [],
            };
          const [repos, pending, conversions] = await Promise.all([
            api
              .listRepositories(m.tenant.id, org.id, { limit: 20 })
              .catch(() => ({ items: [] as RepositoryDto[] })),
            api
              .listDeployments(m.tenant.id, org.id, { limit: 10, status: 'PENDING_APPROVAL' })
              .catch(() => ({ items: [] as DeploymentDto[] })),
            api
              .listConversions(m.tenant.id, org.id, { limit: 5 })
              .catch(() => ({ items: [] as ConversionDto[] })),
          ]);
          return {
            tenantId: m.tenant.id,
            orgId: org.id,
            slug: org.slug,
            name: m.tenant.name,
            repositories: repos.items,
            pending: pending.items.filter((d) => d.requestedByUserId !== me?.id),
            conversions: conversions.items,
          };
        }),
      ),
  });
}

export function DashboardPage() {
  const { me } = useAuth();
  const workspaces = useMyWorkspaces();
  const data = useDashboardData();
  const [filter, setFilter] = useState('');
  const repos = (data.data ?? [])
    .flatMap((w) => w.repositories)
    .filter((r) => r.fullName.toLowerCase().includes(filter.toLowerCase()))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const pending = (data.data ?? []).flatMap((w) => w.pending.map((d) => ({ ...d, slug: w.slug })));
  const conversions = (data.data ?? [])
    .flatMap((w) => w.conversions.map((c) => ({ ...c, slug: w.slug })))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 6);

  return (
    <div className="mx-auto grid w-full max-w-[1440px] gap-6 px-4 py-6 md:px-6 lg:grid-cols-[300px_1fr_320px]">
      {/* Left: workspaces & repositories */}
      <aside className="space-y-6 lg:border-r lg:border-default lg:pr-6">
        <section>
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-sm font-semibold">Workspaces</h2>
            <ButtonLink to="/new/workspace" size="sm" leadingIcon={PlusIcon}>
              New
            </ButtonLink>
          </div>
          <ul className="space-y-1">
            {workspaces.map((m) => (
              <li key={m.tenant.id}>
                <Link
                  to={`/${m.tenant.slug}`}
                  className="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-subtle"
                >
                  <Avatar name={m.tenant.name} size={20} square />
                  <span className="truncate text-sm font-medium">{m.tenant.name}</span>
                  {m.tenant.kind === 'INDIVIDUAL' && (
                    <span className="ml-auto text-xs text-muted">personal</span>
                  )}
                </Link>
              </li>
            ))}
          </ul>
        </section>
        <section>
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-sm font-semibold">Repositories</h2>
            <ButtonLink to="/new/repository" size="sm" leadingIcon={RepoIcon}>
              New
            </ButtonLink>
          </div>
          <SearchInput
            placeholder="Find a repository…"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            aria-label="Find a repository"
          />
          <ul className="mt-2 space-y-0.5">
            {data.isPending
              ? Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="my-2 h-4 w-3/4" />)
              : repos.slice(0, 12).map((r) => (
                  <li key={r.id}>
                    <Link
                      to={`/${r.fullName}`}
                      className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-subtle"
                    >
                      <Avatar name={r.owner} size={16} square />
                      <span className="truncate font-medium">{r.fullName}</span>
                    </Link>
                  </li>
                ))}
            {!data.isPending && repos.length === 0 && (
              <p className="px-2 py-2 text-sm text-muted">No repositories yet.</p>
            )}
          </ul>
        </section>
      </aside>

      {/* Center */}
      <section className="min-w-0 space-y-6">
        <h1 className="text-2xl font-semibold tracking-tight">
          {greeting()}, {me?.displayName?.split(' ')[0] || me?.username}!
        </h1>

        <div>
          <div className="mb-2 flex items-center justify-between">
            <h2 className="font-semibold">Deployments awaiting your approval</h2>
          </div>
          <Box>
            {data.isPending ? (
              <div className="p-4">
                <Skeleton className="h-4 w-1/2" />
              </div>
            ) : pending.length === 0 ? (
              <Blankslate compact icon={CheckIcon} title="Nothing to approve">
                Deployments that need your review show up here.
              </Blankslate>
            ) : (
              pending.map((d) => (
                <Link
                  key={d.id}
                  to={`/${d.slug}/deployments/${d.id}`}
                  className="box-row flex items-center gap-3 hover:bg-subtle"
                >
                  <RocketIcon size={16} className="text-accent" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{d.rule.name}</p>
                    <p className="text-xs text-muted">
                      {d.slug} · {d.environment.toLowerCase()} · requested <RelativeTime iso={d.createdAt} />
                    </p>
                  </div>
                  <DeploymentStatusLabel status={d.status} />
                </Link>
              ))
            )}
          </Box>
        </div>

        <div>
          <div className="mb-2 flex items-center justify-between">
            <h2 className="font-semibold">Recent conversions</h2>
            <ButtonLink to="/new/conversion" size="sm" leadingIcon={SyncIcon}>
              New conversion
            </ButtonLink>
          </div>
          <Box>
            {data.isPending ? (
              <div className="p-4">
                <Skeleton className="h-4 w-1/2" />
              </div>
            ) : conversions.length === 0 ? (
              <Blankslate compact icon={SyncIcon} title="No conversions yet">
                Convert queries between Cortex XQL, Splunk SPL and Microsoft KQL.
              </Blankslate>
            ) : (
              conversions.map((c) => (
                <Link
                  key={c.id}
                  to={`/${c.slug}/conversions/${c.id}`}
                  className="box-row flex items-center gap-3 hover:bg-subtle"
                >
                  <SyncIcon size={16} className="text-muted" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-mono text-[13px]">{c.sourceQuery ?? 'Rule conversion'}</p>
                    <p className="text-xs text-muted">
                      {c.sourceDialect ?? 'rule'} → {c.targetDialect} · <RelativeTime iso={c.createdAt} />
                    </p>
                  </div>
                  <ConversionStatusLabel status={c.status} />
                </Link>
              ))
            )}
          </Box>
        </div>
      </section>

      {/* Right */}
      <aside className="space-y-4">
        <Box header={<span className="font-semibold">Get started</span>}>
          <ol className="space-y-3 p-4 text-sm">
            {[
              [OrganizationIcon, 'Create a team workspace', '/new/workspace'],
              [RepoIcon, 'Create a detection repository', '/new/repository'],
              [SyncIcon, 'Convert your first query', '/new/conversion'],
              [BellIcon, 'Review notifications', '/notifications'],
            ].map(([I, label, to]) => {
              const Ico = I as typeof RepoIcon;
              return (
                <li key={label as string}>
                  <Link to={to as string} className="flex items-center gap-2 hover:text-brand-fg">
                    <Ico size={16} className="text-muted" /> {label as string}
                  </Link>
                </li>
              );
            })}
          </ol>
        </Box>
        <Box header={<span className="font-semibold">Your access</span>}>
          <ul className="divide-y divide-muted-border text-sm">
            {workspaces.map((m) => (
              <li key={m.tenant.id} className="flex items-center gap-2 px-4 py-2.5">
                <span className="truncate">{m.tenant.name}</span>
                <Label className="ml-auto">{m.roles[0]?.replace('tenant.', '') ?? 'member'}</Label>
              </li>
            ))}
          </ul>
        </Box>
      </aside>
    </div>
  );
}
