import {
  BellIcon,
  CheckIcon,
  KeyIcon,
  PersonIcon,
  PlusIcon,
  ShieldLockIcon,
  SignOutIcon,
  TerminalIcon,
} from '@primer/octicons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { clsx } from 'clsx';
import { useState } from 'react';
import { Link, Outlet } from 'react-router';
import { toast } from 'sonner';
import { Button } from '@/components/ui/Button';
import { Avatar, Box, KeyValue, Label, RelativeTime } from '@/components/ui/Display';
import { Blankslate, ErrorState, Flash, SkeletonRows } from '@/components/ui/Feedback';
import { Checkbox, Field, Input, Select, Textarea } from '@/components/ui/Form';
import { LoadMore, PageHeader, SegmentedControl, SideNav } from '@/components/ui/Navigation';
import { ConfirmDialog, Dialog, SecretDialog } from '@/components/ui/Overlay';
import { useAuth } from '@/lib/auth/AuthProvider';
import { formatDate } from '@/lib/format';
import { useTheme } from '@/lib/theme/ThemeProvider';
import { useCursorList } from '@/lib/useCursorList';
import { ContributionsSection } from '@/features/search/Contributions';

export function UserSettingsLayout() {
  return (
    <div className="container-app grid gap-8 py-6 md:grid-cols-[240px_1fr]">
      <SideNav
        label="Personal settings"
        groups={[
          { items: [{ to: '/settings/profile', label: 'Profile', icon: PersonIcon }] },
          {
            title: 'Access',
            items: [
              { to: '/settings/tokens', label: 'Git tokens', icon: KeyIcon },
              { to: '/settings/ssh-keys', label: 'SSH keys', icon: TerminalIcon },
              { to: '/settings/sessions', label: 'Sessions', icon: ShieldLockIcon },
            ],
          },
          { items: [{ to: '/notifications', label: 'Notifications', icon: BellIcon }] },
        ]}
      />
      <div className="min-w-0">
        <Outlet />
      </div>
    </div>
  );
}

export function ProfilePage() {
  const { me } = useAuth();
  const { preference, setPreference } = useTheme();
  if (!me) return null;
  return (
    <div className="max-w-4xl space-y-8">
      <div className="max-w-2xl space-y-8">
        <PageHeader
          title="Profile"
          description="Your identity comes from your organization’s identity provider."
        />
        <div className="flex items-center gap-4">
          <Avatar name={me.displayName || me.username} size={72} />
          <div>
            <p className="text-xl font-semibold">{me.displayName ?? me.username}</p>
            <p className="text-muted">@{me.username}</p>
            <Link to={`/users/${me.username}`} className="link text-sm">
              View your public profile
            </Link>
          </div>
        </div>
        <KeyValue
          items={[
            { label: 'Username', value: me.username },
            { label: 'Email', value: me.email ?? '—' },
            { label: 'User ID', value: <code className="font-mono text-xs">{me.id}</code> },
          ]}
        />
        <Flash variant="info">Name, email, password and MFA are managed at your identity provider.</Flash>
        <section>
          <h2 className="mb-2 font-semibold">Workspaces</h2>
          <Box>
            {me.memberships.map((m) => (
              <Link
                key={m.tenant.id}
                to={`/${m.tenant.slug}`}
                className="box-row flex items-center gap-3 hover:bg-subtle"
              >
                <Avatar name={m.tenant.name} size={24} square />
                <span className="flex-1 font-medium">{m.tenant.name}</span>
                {m.roles.map((r) => (
                  <Label key={r}>{r}</Label>
                ))}
              </Link>
            ))}
          </Box>
        </section>
        <section className="max-w-xs">
          <Field label="Theme">
            <Select value={preference} onChange={(e) => setPreference(e.target.value as typeof preference)}>
              <option value="system">Sync with system</option>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </Select>
          </Field>
        </section>
      </div>
      <ContributionsSection username={me.username} />
    </div>
  );
}

export function GitTokensPage() {
  const { api } = useAuth();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [write, setWrite] = useState(true);
  const [days, setDays] = useState('90');
  const [secret, setSecret] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const tokens = useQuery({ queryKey: ['git-tokens'], queryFn: () => api.listGitTokens() });
  const create = useMutation({
    mutationFn: () =>
      api.createGitToken({
        name: name.trim(),
        scopes: write ? ['git:read', 'git:write'] : ['git:read'],
        expiresInDays: Number(days),
      }),
    onSuccess: (t) => {
      setOpen(false);
      setName('');
      setSecret(t.token);
      void qc.invalidateQueries({ queryKey: ['git-tokens'] });
    },
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api.revokeGitToken(id),
    onSuccess: () => {
      setRevoking(null);
      void qc.invalidateQueries({ queryKey: ['git-tokens'] });
    },
  });
  const items = tokens.data ?? [];
  return (
    <div className="max-w-3xl">
      <PageHeader
        title="Git tokens"
        description="Use a token as the password for Git over HTTPS (username = your username)."
        actions={
          <Button variant="primary" leadingIcon={PlusIcon} onClick={() => setOpen(true)}>
            Generate token
          </Button>
        }
      />
      {tokens.isPending ? (
        <SkeletonRows />
      ) : tokens.error ? (
        <ErrorState error={tokens.error} />
      ) : items.length === 0 ? (
        <Box>
          <Blankslate compact icon={KeyIcon} title="No tokens" />
        </Box>
      ) : (
        <Box>
          {items.map((t) => (
            <div key={t.id} className="box-row flex flex-wrap items-center gap-3">
              <KeyIcon size={16} className="text-muted" />
              <div className="min-w-0 flex-1">
                <p className="font-medium">
                  {t.name} <code className="ml-1 font-mono text-xs text-muted">{t.displayPrefix}…</code>
                </p>
                <p className="text-xs text-muted">
                  expires {formatDate(t.expiresAt)} ·{' '}
                  {t.lastUsedAt ? (
                    <>
                      last used <RelativeTime iso={t.lastUsedAt} />
                    </>
                  ) : (
                    'never used'
                  )}
                </p>
              </div>
              {t.scopes.map((s) => (
                <Label key={s}>{s}</Label>
              ))}
              <Button size="sm" variant="danger" onClick={() => setRevoking(t.id)}>
                Revoke
              </Button>
            </div>
          ))}
        </Box>
      )}
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="Generate Git token"
        footer={
          <>
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              variant="primary"
              disabled={!name.trim()}
              loading={create.isPending}
              onClick={() => create.mutate()}
            >
              Generate
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Note" required>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="laptop" autoFocus />
          </Field>
          <Field label="Expiration">
            <Select value={days} onChange={(e) => setDays(e.target.value)}>
              <option value="30">30 days</option>
              <option value="90">90 days</option>
              <option value="365">1 year</option>
            </Select>
          </Field>
          <Checkbox
            label="Allow push (git:write)"
            description="Without it the token can only clone and fetch."
            checked={write}
            onChange={(e) => setWrite(e.target.checked)}
          />
          {create.error ? <ErrorState error={create.error} /> : null}
        </div>
      </Dialog>
      <SecretDialog
        open={!!secret}
        onClose={() => setSecret(null)}
        title="Your new Git token"
        secret={secret}
      />
      <ConfirmDialog
        open={!!revoking}
        onOpenChange={(o) => !o && setRevoking(null)}
        title="Revoke this token?"
        confirmLabel="Revoke"
        danger
        pending={revoke.isPending}
        error={revoke.error}
        onConfirm={() => revoking && revoke.mutate(revoking)}
      >
        Git clients using it are rejected immediately.
      </ConfirmDialog>
    </div>
  );
}

export function SshKeysPage() {
  const { api } = useAuth();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [publicKey, setPublicKey] = useState('');
  const [removing, setRemoving] = useState<string | null>(null);
  const keys = useQuery({ queryKey: ['ssh-keys'], queryFn: () => api.listSshKeys() });
  const add = useMutation({
    mutationFn: () => api.addSshKey({ title: title.trim(), publicKey: publicKey.trim() }),
    onSuccess: () => {
      toast.success('SSH key added');
      setOpen(false);
      setTitle('');
      setPublicKey('');
      void qc.invalidateQueries({ queryKey: ['ssh-keys'] });
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.removeSshKey(id),
    onSuccess: () => {
      setRemoving(null);
      void qc.invalidateQueries({ queryKey: ['ssh-keys'] });
    },
  });
  const items = keys.data ?? [];
  return (
    <div className="max-w-3xl">
      <PageHeader
        title="SSH keys"
        description="Clone and push over SSH with these public keys."
        actions={
          <Button variant="primary" leadingIcon={PlusIcon} onClick={() => setOpen(true)}>
            New SSH key
          </Button>
        }
      />
      {keys.isPending ? (
        <SkeletonRows />
      ) : keys.error ? (
        <ErrorState error={keys.error} />
      ) : items.length === 0 ? (
        <Box>
          <Blankslate compact icon={TerminalIcon} title="No SSH keys" />
        </Box>
      ) : (
        <Box>
          {items.map((k) => (
            <div key={k.id} className="box-row flex flex-wrap items-center gap-3">
              <TerminalIcon size={16} className="text-muted" />
              <div className="min-w-0 flex-1">
                <p className="font-medium">{k.title}</p>
                <p className="break-all font-mono text-xs text-muted">{k.fingerprint}</p>
                <p className="text-xs text-muted">
                  added <RelativeTime iso={k.createdAt} />
                </p>
              </div>
              <Button size="sm" variant="danger" onClick={() => setRemoving(k.id)}>
                Delete
              </Button>
            </div>
          ))}
        </Box>
      )}
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="Add SSH key"
        footer={
          <>
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              variant="primary"
              disabled={!title.trim() || !publicKey.trim()}
              loading={add.isPending}
              onClick={() => add.mutate()}
            >
              Add key
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Title" required>
            <Input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Work laptop"
              autoFocus
            />
          </Field>
          <Field label="Public key" required hint="Begins with ssh-ed25519, ecdsa-sha2-… or ssh-rsa">
            <Textarea
              rows={5}
              value={publicKey}
              onChange={(e) => setPublicKey(e.target.value)}
              className="font-mono text-xs"
              spellCheck={false}
            />
          </Field>
          {add.error ? <ErrorState error={add.error} /> : null}
        </div>
      </Dialog>
      <ConfirmDialog
        open={!!removing}
        onOpenChange={(o) => !o && setRemoving(null)}
        title="Delete this SSH key?"
        confirmLabel="Delete"
        danger
        pending={remove.isPending}
        error={remove.error}
        onConfirm={() => removing && remove.mutate(removing)}
      />
    </div>
  );
}

export function SessionsPage() {
  const { api, signOut } = useAuth();
  const [confirm, setConfirm] = useState(false);
  const sessions = useQuery({ queryKey: ['sessions'], queryFn: () => api.listSessions() });
  const revoke = useMutation({
    mutationFn: () => api.revokeAllSessions(),
    onSuccess: () => {
      toast.success('All sessions signed out');
      void signOut();
    },
  });
  return (
    <div className="max-w-3xl">
      <PageHeader
        title="Sessions"
        description="Where your account is signed in."
        actions={
          <Button variant="danger" leadingIcon={SignOutIcon} onClick={() => setConfirm(true)}>
            Sign out everywhere
          </Button>
        }
      />
      {sessions.isPending ? (
        <SkeletonRows />
      ) : sessions.error ? (
        <ErrorState error={sessions.error} />
      ) : sessions.data.items.length === 0 ? (
        <Box>
          <Blankslate compact title="No active sessions reported" />
        </Box>
      ) : (
        <Box>
          {sessions.data.items.map((s) => (
            <div key={s.id} className="box-row flex items-center gap-3">
              <ShieldLockIcon size={16} className="text-muted" />
              <div className="min-w-0 flex-1">
                <p className="font-mono text-sm">{s.ipAddress}</p>
                <p className="text-xs text-muted">
                  started <RelativeTime iso={s.startedAt} /> · last activity{' '}
                  <RelativeTime iso={s.lastAccessAt} />
                </p>
              </div>
            </div>
          ))}
        </Box>
      )}
      <p className="mt-3 text-xs text-muted">Source: {sessions.data?.source ?? 'identity provider'}</p>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title="Sign out of all sessions?"
        confirmLabel="Sign out everywhere"
        danger
        pending={revoke.isPending}
        error={revoke.error}
        onConfirm={() => revoke.mutate()}
      >
        Every device, including this one, must sign in again. API keys of service accounts are not affected.
      </ConfirmDialog>
    </div>
  );
}

export function NotificationsPage() {
  const { api } = useAuth();
  const qc = useQueryClient();
  const [filter, setFilter] = useState<'unread' | 'all'>('unread');
  const list = useCursorList(['notifications', filter], (cursor) =>
    api.listNotifications({ limit: 50, cursor, all: filter === 'all' || undefined }),
  );
  const refresh = () => void qc.invalidateQueries({ queryKey: ['notifications'] });
  const markRead = useMutation({
    mutationFn: (id: number) => api.markNotificationRead(id),
    onSuccess: refresh,
  });
  const markAll = useMutation({ mutationFn: () => api.markAllNotificationsRead(), onSuccess: refresh });
  const items = filter === 'unread' ? list.items.filter((n) => !n.read) : list.items;
  return (
    <div className="container-narrow py-6">
      <PageHeader
        title="Notifications"
        actions={
          <Button leadingIcon={CheckIcon} loading={markAll.isPending} onClick={() => markAll.mutate()}>
            Mark all as read
          </Button>
        }
      />
      <SegmentedControl
        label="Filter"
        value={filter}
        onChange={setFilter}
        options={[
          { value: 'unread', label: 'Unread' },
          { value: 'all', label: 'All' },
        ]}
      />
      <div className="mt-3">
        {list.isPending ? (
          <SkeletonRows />
        ) : list.error ? (
          <ErrorState error={list.error} />
        ) : items.length === 0 ? (
          <Box>
            <Blankslate icon={BellIcon} title={filter === 'unread' ? 'All caught up' : 'No notifications'}>
              Reviews, mentions and repository activity you watch appear here.
            </Blankslate>
          </Box>
        ) : (
          <Box>
            {items.map((n) => (
              <div
                key={n.id}
                className={clsx('box-row flex items-start gap-3', !n.read && 'bg-brand-subtle/30')}
              >
                <span
                  className={clsx(
                    'mt-2 h-2 w-2 shrink-0 rounded-full',
                    n.read ? 'bg-transparent' : 'bg-brand',
                  )}
                />
                <div className="min-w-0 flex-1">
                  <p className="font-medium">
                    {n.link && n.link.startsWith('/') ? (
                      <Link to={n.link} className="hover:text-brand-fg">
                        {n.title}
                      </Link>
                    ) : (
                      n.title
                    )}
                  </p>
                  {n.body && <p className="text-sm text-muted">{n.body}</p>}
                  <p className="text-xs text-muted">
                    {n.type} · <RelativeTime iso={n.createdAt} />
                  </p>
                </div>
                {!n.read && (
                  <Button size="sm" variant="invisible" onClick={() => markRead.mutate(n.id)}>
                    Mark read
                  </Button>
                )}
              </div>
            ))}
          </Box>
        )}
        <LoadMore {...list.loadMore} />
      </div>
    </div>
  );
}
