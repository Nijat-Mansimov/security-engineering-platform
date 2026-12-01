import { PeopleIcon, PersonAddIcon, TrashIcon } from '@primer/octicons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { Button } from '@/components/ui/Button';
import { Avatar, Box, RelativeTime } from '@/components/ui/Display';
import { Blankslate, ErrorState, PageSpinner, SkeletonRows } from '@/components/ui/Feedback';
import { Field, Input, SearchInput, Textarea, fieldError, toSlug } from '@/components/ui/Form';
import { Breadcrumbs, LoadMore, PageHeader } from '@/components/ui/Navigation';
import { ConfirmDialog, Dialog } from '@/components/ui/Overlay';
import { useAuth } from '@/lib/auth/AuthProvider';
import { useCursorList } from '@/lib/useCursorList';
import { useWs } from '@/lib/workspace';

export function TeamsPage() {
  const ws = useWs();
  const { api } = useAuth();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [filter, setFilter] = useState('');
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const canCreate = ws.can('team.create') || ws.can('organization.manage');
  const list = useCursorList(['teams', ws.o], (cursor) => api.listTeams(ws.t, ws.o, { limit: 100, cursor }));
  const create = useMutation({
    mutationFn: () =>
      api.createTeam(ws.t, ws.o, {
        name: name.trim(),
        slug: toSlug(name),
        description: description.trim() || undefined,
      }),
    onSuccess: (team) => {
      toast.success(`Team ${team.name} created`);
      void qc.invalidateQueries({ queryKey: ['teams', ws.o] });
      navigate(team.id);
    },
  });
  const items = list.items.filter((t) => t.name.toLowerCase().includes(filter.toLowerCase()));
  return (
    <div className="container-narrow py-8">
      <PageHeader
        title="Teams"
        description="Group members to grant repository and organization roles together."
        actions={
          canCreate && (
            <Button variant="primary" leadingIcon={PeopleIcon} onClick={() => setOpen(true)}>
              New team
            </Button>
          )
        }
      />
      <SearchInput
        className="mb-4"
        placeholder="Find a team…"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        aria-label="Find a team"
      />
      {list.isPending ? (
        <SkeletonRows />
      ) : list.error ? (
        <ErrorState error={list.error} />
      ) : items.length === 0 ? (
        <Box>
          <Blankslate icon={PeopleIcon} title={list.items.length ? 'No teams match' : 'No teams yet'}>
            Teams make it easy to give a group access to repositories.
          </Blankslate>
        </Box>
      ) : (
        <Box>
          {items.map((t) => (
            <Link key={t.id} to={t.id} className="box-row flex items-center gap-3 hover:bg-subtle">
              <Avatar name={t.name} size={32} square />
              <div className="min-w-0 flex-1">
                <p className="font-semibold">{t.name}</p>
                <p className="text-xs text-muted">
                  @{ws.organization.slug}/{t.slug}
                  {t.description ? ` · ${t.description}` : ''}
                </p>
              </div>
              <span className="text-xs text-muted">
                created <RelativeTime iso={t.createdAt} />
              </span>
            </Link>
          ))}
        </Box>
      )}
      <LoadMore {...list.loadMore} />
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="Create a team"
        footer={
          <>
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              variant="primary"
              disabled={!toSlug(name)}
              loading={create.isPending}
              onClick={() => create.mutate()}
            >
              Create team
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field
            label="Team name"
            required
            error={fieldError(create.error, 'name') ?? fieldError(create.error, 'slug')}
            hint={toSlug(name) ? `@${ws.organization.slug}/${toSlug(name)}` : undefined}
          >
            <Input value={name} onChange={(e) => setName(e.target.value)} autoFocus />
          </Field>
          <Field label="Description" hint="Optional">
            <Textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
          </Field>
          {create.error && !fieldError(create.error, 'name') ? <ErrorState error={create.error} /> : null}
        </div>
      </Dialog>
    </div>
  );
}

export function TeamDetailPage() {
  const ws = useWs();
  const { teamId = '' } = useParams();
  const { api } = useAuth();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [adding, setAdding] = useState(false);
  const [username, setUsername] = useState('');
  const [removeUser, setRemoveUser] = useState<{ id: string; username: string } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const canManage = ws.can('team.members.manage') || ws.can('team.manage') || ws.can('organization.manage');
  const team = useQuery({ queryKey: ['team', teamId], queryFn: () => api.getTeam(ws.t, ws.o, teamId) });
  const members = useCursorList(['team-members', teamId], (cursor) =>
    api.listTeamMembers(ws.t, ws.o, teamId, { limit: 100, cursor }),
  );
  const add = useMutation({
    mutationFn: () => api.addTeamMember(ws.t, ws.o, teamId, { username: username.trim() }),
    onSuccess: () => {
      toast.success('Member added');
      setAdding(false);
      setUsername('');
      void qc.invalidateQueries({ queryKey: ['team-members', teamId] });
    },
  });
  const remove = useMutation({
    mutationFn: (userId: string) => api.removeTeamMember(ws.t, ws.o, teamId, userId),
    onSuccess: () => {
      setRemoveUser(null);
      void qc.invalidateQueries({ queryKey: ['team-members', teamId] });
    },
  });
  const del = useMutation({
    mutationFn: () => api.deleteTeam(ws.t, ws.o, teamId),
    onSuccess: () => {
      toast.success('Team deleted');
      void qc.invalidateQueries({ queryKey: ['teams', ws.o] });
      navigate('..', { relative: 'path' });
    },
  });
  if (team.isPending) return <PageSpinner />;
  if (team.error)
    return (
      <div className="container-narrow py-8">
        <ErrorState error={team.error} />
      </div>
    );
  const t = team.data;
  return (
    <div className="container-narrow py-8">
      <Breadcrumbs items={[{ label: 'Teams', to: `/${ws.organization.slug}/teams` }, { label: t.name }]} />
      <div className="mt-4">
        <PageHeader
          title={t.name}
          description={t.description ?? `@${ws.organization.slug}/${t.slug}`}
          actions={
            canManage && (
              <>
                <Button leadingIcon={PersonAddIcon} onClick={() => setAdding(true)}>
                  Add member
                </Button>
                <Button variant="danger" leadingIcon={TrashIcon} onClick={() => setDeleting(true)}>
                  Delete team
                </Button>
              </>
            )
          }
        />
      </div>
      {members.isPending ? (
        <SkeletonRows />
      ) : members.error ? (
        <ErrorState error={members.error} />
      ) : members.items.length === 0 ? (
        <Box>
          <Blankslate icon={PeopleIcon} title="This team has no members yet" />
        </Box>
      ) : (
        <Box header={<span className="font-semibold">{members.items.length} members</span>}>
          {members.items.map((m) => (
            <div key={m.user.id} className="box-row flex items-center gap-3">
              <Avatar name={m.user.displayName || m.user.username} size={28} />
              <div className="min-w-0 flex-1">
                <p className="font-medium">{m.user.displayName || m.user.username}</p>
                <p className="text-xs text-muted">
                  @{m.user.username} · added <RelativeTime iso={m.addedAt} />
                </p>
              </div>
              {canManage && (
                <Button
                  size="sm"
                  variant="invisible"
                  leadingIcon={TrashIcon}
                  aria-label={`Remove ${m.user.username}`}
                  onClick={() => setRemoveUser({ id: m.user.id, username: m.user.username })}
                />
              )}
            </div>
          ))}
        </Box>
      )}
      <LoadMore {...members.loadMore} />
      <Dialog
        open={adding}
        onOpenChange={setAdding}
        title={`Add a member to ${t.name}`}
        description="Team members must already be members of the workspace."
        footer={
          <>
            <Button onClick={() => setAdding(false)}>Cancel</Button>
            <Button
              variant="primary"
              disabled={!username.trim()}
              loading={add.isPending}
              onClick={() => add.mutate()}
            >
              Add
            </Button>
          </>
        }
      >
        <Field label="Username" required error={fieldError(add.error, 'username')}>
          <Input value={username} onChange={(e) => setUsername(e.target.value)} autoFocus />
        </Field>
        {add.error && !fieldError(add.error, 'username') ? (
          <ErrorState error={add.error} className="mt-3" />
        ) : null}
      </Dialog>
      <ConfirmDialog
        open={!!removeUser}
        onOpenChange={(o) => !o && setRemoveUser(null)}
        title={`Remove ${removeUser?.username} from ${t.name}?`}
        confirmLabel="Remove"
        pending={remove.isPending}
        error={remove.error}
        onConfirm={() => removeUser && remove.mutate(removeUser.id)}
      >
        Access granted through this team is revoked.
      </ConfirmDialog>
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={`Delete team ${t.name}?`}
        confirmLabel="Delete team"
        danger
        confirmText={t.slug}
        pending={del.isPending}
        error={del.error}
        onConfirm={() => del.mutate()}
      >
        Role assignments made to this team are removed.
      </ConfirmDialog>
    </div>
  );
}
