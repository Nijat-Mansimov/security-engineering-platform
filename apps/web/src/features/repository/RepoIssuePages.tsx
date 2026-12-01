import {
  CheckIcon,
  IssueClosedIcon,
  IssueOpenedIcon,
  MilestoneIcon,
  PencilIcon,
  TagIcon,
  TrashIcon,
} from '@primer/octicons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { Button, ButtonLink } from '@/components/ui/Button';
import { Avatar, Box, Label, ProgressBar, RelativeTime, StateLabel } from '@/components/ui/Display';
import { Blankslate, ErrorState, PageSpinner, SkeletonRows } from '@/components/ui/Feedback';
import { Field, Input, Select, Textarea } from '@/components/ui/Form';
import { Markdown } from '@/components/ui/Markdown';
import { MarkdownEditor } from '@/components/ui/MarkdownEditor';
import { LoadMore, PageHeader, SegmentedControl } from '@/components/ui/Navigation';
import { ConfirmDialog, Dialog } from '@/components/ui/Overlay';
import type { LabelDto, MilestoneDto } from '@/lib/api/types';
import { useAuth } from '@/lib/auth/AuthProvider';
import { formatDate } from '@/lib/format';
import { useCursorList } from '@/lib/useCursorList';
import { useRepo } from './useRepository';

/** Label chip in the label's own colour (validated hex), readable text. */
export function IssueLabel({ label }: { label: LabelDto }) {
  const hex = /^#?[0-9a-f]{6}$/i.test(label.color) ? `#${label.color.replace('#', '')}` : '#6b7b8f';
  return (
    <span
      title={label.description || undefined}
      className="inline-flex items-center rounded-full border px-2 text-xs font-medium leading-5"
      style={{ borderColor: `${hex}88`, background: `${hex}22`, color: 'var(--fg-default)' }}
    >
      <span className="mr-1.5 h-2 w-2 rounded-full" style={{ background: hex }} />
      {label.name}
    </span>
  );
}

export function IssuesPage() {
  const { t, r, canWrite } = useRepo();
  const { api } = useAuth();
  const [state, setState] = useState<'open' | 'closed' | 'all'>('open');
  const list = useCursorList(['issues', r, state], (cursor) =>
    api.listIssues(t, r, { limit: 25, cursor, state }),
  );
  return (
    <div className="container-app py-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          label="Issue state"
          value={state}
          onChange={setState}
          options={[
            { value: 'open', label: 'Open', icon: IssueOpenedIcon },
            { value: 'closed', label: 'Closed', icon: CheckIcon },
            { value: 'all', label: 'All' },
          ]}
        />
        <div className="flex gap-2">
          <ButtonLink to="../labels" relative="path" leadingIcon={TagIcon}>
            Labels
          </ButtonLink>
          <ButtonLink to="../milestones" relative="path" leadingIcon={MilestoneIcon}>
            Milestones
          </ButtonLink>
          {canWrite && (
            <ButtonLink to="new" variant="primary">
              New issue
            </ButtonLink>
          )}
        </div>
      </div>
      {list.isPending ? (
        <SkeletonRows rows={5} />
      ) : list.error ? (
        <ErrorState error={list.error} />
      ) : list.items.length === 0 ? (
        <Box>
          <Blankslate icon={IssueOpenedIcon} title={state === 'open' ? 'No open issues' : 'No issues'}>
            Track false positives, tuning requests and detection gaps as issues.
          </Blankslate>
        </Box>
      ) : (
        <Box>
          {list.items.map((issue) => (
            <div key={issue.number} className="box-row flex gap-3 hover:bg-subtle/60">
              {issue.state === 'open' ? (
                <IssueOpenedIcon size={16} className="mt-0.5 text-success" />
              ) : (
                <IssueClosedIcon size={16} className="mt-0.5 text-done" />
              )}
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Link to={String(issue.number)} className="font-semibold hover:text-brand-fg">
                    {issue.title}
                  </Link>
                  {issue.labels?.map((l) => (
                    <IssueLabel key={l.id} label={l} />
                  ))}
                </div>
                <p className="mt-0.5 text-xs text-muted">
                  #{issue.number} opened <RelativeTime iso={issue.createdAt} /> by {issue.author.username}
                  {issue.milestone ? ` · ${issue.milestone.title}` : ''}
                </p>
              </div>
              {issue.comments > 0 && <span className="text-xs text-muted">{issue.comments} comments</span>}
            </div>
          ))}
        </Box>
      )}
      <LoadMore {...list.loadMore} />
    </div>
  );
}

export function NewIssuePage() {
  const { t, r } = useRepo();
  const { api } = useAuth();
  const navigate = useNavigate();
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const create = useMutation({
    mutationFn: () => api.createIssue(t, r, { title: title.trim(), body: body.trim() || undefined }),
    onSuccess: (issue) => navigate(`../${issue.number}`, { relative: 'path' }),
  });
  return (
    <div className="container-narrow py-6">
      <PageHeader title="New issue" />
      <div className="space-y-4">
        <Field label="Title" required>
          <Input value={title} onChange={(e) => setTitle(e.target.value)} autoFocus />
        </Field>
        <MarkdownEditor
          value={body}
          onChange={setBody}
          label="Description"
          placeholder="Describe the detection gap, false positive or request"
          rows={10}
        />
        {create.error ? <ErrorState error={create.error} /> : null}
        <div className="flex justify-end">
          <Button
            variant="primary"
            disabled={!title.trim()}
            loading={create.isPending}
            onClick={() => create.mutate()}
          >
            Submit new issue
          </Button>
        </div>
      </div>
    </div>
  );
}

export function IssueDetailPage() {
  const { t, r, canWrite } = useRepo();
  const { number = '0' } = useParams();
  const n = Number(number);
  const { api } = useAuth();
  const qc = useQueryClient();
  const [comment, setComment] = useState('');
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState('');
  const issue = useQuery({ queryKey: ['issue', r, n], queryFn: () => api.getIssue(t, r, n) });
  const comments = useQuery({
    queryKey: ['issue-comments', r, n],
    queryFn: () => api.listIssueComments(t, r, n),
  });
  const labels = useQuery({
    queryKey: ['labels', r],
    queryFn: () => api.listLabels(t, r),
    enabled: canWrite,
  });
  const milestones = useQuery({
    queryKey: ['milestones', r, 'open'],
    queryFn: () => api.listMilestones(t, r, 'open'),
    enabled: canWrite,
  });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['issue', r, n] });
    void qc.invalidateQueries({ queryKey: ['issues', r] });
  };
  const addComment = useMutation({
    mutationFn: () => api.createIssueComment(t, r, n, { body: comment.trim() }),
    onSuccess: () => {
      setComment('');
      void qc.invalidateQueries({ queryKey: ['issue-comments', r, n] });
      refresh();
    },
  });
  const update = useMutation({
    mutationFn: (body: { title?: string; state?: 'open' | 'closed' }) => api.updateIssue(t, r, n, body),
    onSuccess: () => {
      setEditing(false);
      refresh();
    },
  });
  const setLabels = useMutation({
    mutationFn: (ids: number[]) => api.setIssueLabels(t, r, n, ids),
    onSuccess: refresh,
  });
  const setMilestone = useMutation({
    mutationFn: (id: number | null) => api.setIssueMilestone(t, r, n, id),
    onSuccess: refresh,
  });
  if (issue.isPending) return <PageSpinner />;
  if (issue.error)
    return (
      <div className="container-app py-6">
        <ErrorState error={issue.error} />
      </div>
    );
  const i = issue.data;
  const current = new Set((i.labels ?? []).map((l) => l.id));
  return (
    <div className="container-app py-6">
      <div className="border-b border-default pb-4">
        {editing ? (
          <div className="flex gap-2">
            <Input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="h-10 text-lg"
              aria-label="Title"
            />
            <Button
              variant="primary"
              loading={update.isPending}
              onClick={() => update.mutate({ title: title.trim() })}
            >
              Save
            </Button>
            <Button variant="invisible" onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
        ) : (
          <div className="flex items-start gap-2">
            <h1 className="min-w-0 flex-1 text-[26px] leading-tight">
              {i.title} <span className="text-muted">#{i.number}</span>
            </h1>
            {canWrite && (
              <Button
                size="sm"
                leadingIcon={PencilIcon}
                onClick={() => {
                  setTitle(i.title);
                  setEditing(true);
                }}
              >
                Edit
              </Button>
            )}
          </div>
        )}
        <div className="mt-2 flex items-center gap-2 text-sm">
          <StateLabel state={i.state === 'open' ? 'open' : 'closed'} kind="issue" />
          <span className="text-muted">
            <strong className="text-fg">{i.author.username}</strong> opened this issue{' '}
            <RelativeTime iso={i.createdAt} /> · {i.comments} comments
          </span>
        </div>
      </div>
      <div className="mt-6 grid gap-8 lg:grid-cols-[1fr_260px]">
        <div className="min-w-0 space-y-5">
          {[{ id: 0, body: i.body, author: i.author, createdAt: i.createdAt }, ...(comments.data ?? [])].map(
            (c) => (
              <div key={c.id} className="flex gap-3">
                <Avatar name={c.author.username} size={36} />
                <div className="box min-w-0 flex-1">
                  <div className="border-b border-default bg-subtle px-4 py-2 text-sm">
                    <strong>{c.author.username}</strong> commented <RelativeTime iso={c.createdAt} />
                  </div>
                  <div className="p-4">
                    <Markdown source={c.body} />
                  </div>
                </div>
              </div>
            ),
          )}
          <div className="flex gap-3">
            <Avatar name="you" size={36} className="invisible" />
            <div className="min-w-0 flex-1 space-y-2">
              <MarkdownEditor value={comment} onChange={setComment} />
              {addComment.error ? <ErrorState error={addComment.error} /> : null}
              <div className="flex justify-end gap-2">
                {canWrite && (
                  <Button
                    leadingIcon={i.state === 'open' ? IssueClosedIcon : IssueOpenedIcon}
                    loading={update.isPending && !!update.variables?.state}
                    onClick={() => update.mutate({ state: i.state === 'open' ? 'closed' : 'open' })}
                  >
                    {i.state === 'open' ? 'Close issue' : 'Reopen issue'}
                  </Button>
                )}
                <Button
                  variant="primary"
                  disabled={!comment.trim()}
                  loading={addComment.isPending}
                  onClick={() => addComment.mutate()}
                >
                  Comment
                </Button>
              </div>
            </div>
          </div>
        </div>
        <aside className="space-y-5 text-sm">
          <section>
            <h3 className="mb-2 font-semibold text-muted">Labels</h3>
            <div className="flex flex-wrap gap-1">
              {(i.labels ?? []).length ? (
                i.labels!.map((l) => <IssueLabel key={l.id} label={l} />)
              ) : (
                <span className="text-muted">None yet</span>
              )}
            </div>
            {canWrite && labels.data && labels.data.length > 0 && (
              <div className="mt-2 space-y-1">
                {labels.data.map((l) => (
                  <label key={l.id} className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      className="accent-[var(--brand)]"
                      checked={current.has(l.id)}
                      onChange={(e) => {
                        const next = new Set(current);
                        if (e.target.checked) next.add(l.id);
                        else next.delete(l.id);
                        setLabels.mutate([...next]);
                      }}
                    />
                    <IssueLabel label={l} />
                  </label>
                ))}
              </div>
            )}
          </section>
          <section className="border-t border-default pt-4">
            <h3 className="mb-2 font-semibold text-muted">Milestone</h3>
            {canWrite ? (
              <Select
                value={i.milestone?.id ?? ''}
                onChange={(e) => setMilestone.mutate(e.target.value ? Number(e.target.value) : null)}
                aria-label="Milestone"
              >
                <option value="">No milestone</option>
                {(milestones.data ?? []).map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.title}
                  </option>
                ))}
              </Select>
            ) : (
              <span className="text-muted">{i.milestone?.title ?? 'No milestone'}</span>
            )}
          </section>
          {setLabels.error || setMilestone.error ? (
            <ErrorState error={setLabels.error ?? setMilestone.error} />
          ) : null}
        </aside>
      </div>
    </div>
  );
}

const PALETTE = ['0f8c7e', 'd98a1c', 'c93c3c', '2f6fd6', '7a4fd1', '1e8e4e', '506176', 'b7791f'];

export function LabelsPage() {
  const { t, r, canWrite } = useRepo();
  const { api } = useAuth();
  const qc = useQueryClient();
  const [editing, setEditing] = useState<Partial<LabelDto> | null>(null);
  const [deleting, setDeleting] = useState<LabelDto | null>(null);
  const labels = useQuery({ queryKey: ['labels', r], queryFn: () => api.listLabels(t, r) });
  const save = useMutation({
    mutationFn: (l: Partial<LabelDto>) => {
      const body = {
        name: l.name!.trim(),
        color: `#${(l.color ?? PALETTE[0]!).replace('#', '')}`,
        description: l.description?.trim() || undefined,
      };
      return l.id ? api.updateLabel(t, r, l.id, body) : api.createLabel(t, r, body);
    },
    onSuccess: () => {
      setEditing(null);
      void qc.invalidateQueries({ queryKey: ['labels', r] });
    },
  });
  const del = useMutation({
    mutationFn: (id: number) => api.deleteLabel(t, r, id),
    onSuccess: () => {
      setDeleting(null);
      void qc.invalidateQueries({ queryKey: ['labels', r] });
    },
  });
  return (
    <div className="container-narrow py-6">
      <PageHeader
        title="Labels"
        actions={
          canWrite && (
            <Button variant="primary" onClick={() => setEditing({ color: PALETTE[0] })}>
              New label
            </Button>
          )
        }
      />
      {labels.isPending ? (
        <SkeletonRows />
      ) : labels.error ? (
        <ErrorState error={labels.error} />
      ) : labels.data.length === 0 ? (
        <Box>
          <Blankslate icon={TagIcon} title="No labels yet">
            Labels categorise issues, e.g. “false-positive” or “tuning”.
          </Blankslate>
        </Box>
      ) : (
        <Box header={<span className="font-semibold">{labels.data.length} labels</span>}>
          {labels.data.map((l) => (
            <div key={l.id} className="box-row flex items-center gap-3">
              <div className="w-48">
                <IssueLabel label={l} />
              </div>
              <span className="min-w-0 flex-1 truncate text-sm text-muted">{l.description}</span>
              {canWrite && (
                <>
                  <Button size="sm" variant="invisible" onClick={() => setEditing(l)}>
                    Edit
                  </Button>
                  <Button
                    size="sm"
                    variant="invisible"
                    leadingIcon={TrashIcon}
                    aria-label={`Delete ${l.name}`}
                    onClick={() => setDeleting(l)}
                  />
                </>
              )}
            </div>
          ))}
        </Box>
      )}
      <Dialog
        open={!!editing}
        onOpenChange={(o) => !o && setEditing(null)}
        title={editing?.id ? 'Edit label' : 'New label'}
        footer={
          <>
            <Button onClick={() => setEditing(null)}>Cancel</Button>
            <Button
              variant="primary"
              disabled={!editing?.name?.trim()}
              loading={save.isPending}
              onClick={() => editing && save.mutate(editing)}
            >
              Save label
            </Button>
          </>
        }
      >
        {editing && (
          <div className="space-y-4">
            <div>
              <IssueLabel
                label={{
                  id: 0,
                  name: editing.name || 'Label preview',
                  color: editing.color ?? PALETTE[0]!,
                  description: '',
                }}
              />
            </div>
            <Field label="Name" required>
              <Input
                value={editing.name ?? ''}
                onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                autoFocus
              />
            </Field>
            <Field label="Description">
              <Input
                value={editing.description ?? ''}
                onChange={(e) => setEditing({ ...editing, description: e.target.value })}
              />
            </Field>
            <Field label="Colour" hint="Hex colour without #">
              <div className="flex items-center gap-2">
                <Input
                  value={(editing.color ?? '').replace('#', '')}
                  onChange={(e) => setEditing({ ...editing, color: e.target.value })}
                  className="w-28 font-mono"
                  maxLength={6}
                />
                {PALETTE.map((c) => (
                  <button
                    key={c}
                    type="button"
                    aria-label={`Use #${c}`}
                    onClick={() => setEditing({ ...editing, color: c })}
                    className="h-6 w-6 rounded-md border border-default"
                    style={{ background: `#${c}` }}
                  />
                ))}
              </div>
            </Field>
            {save.error ? <ErrorState error={save.error} /> : null}
          </div>
        )}
      </Dialog>
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Delete label ${deleting?.name}?`}
        confirmLabel="Delete"
        danger
        pending={del.isPending}
        error={del.error}
        onConfirm={() => deleting && del.mutate(deleting.id)}
      >
        It is removed from all issues.
      </ConfirmDialog>
    </div>
  );
}

export function MilestonesPage() {
  const { t, r, canWrite } = useRepo();
  const { api } = useAuth();
  const qc = useQueryClient();
  const [state, setState] = useState<'open' | 'closed'>('open');
  const [editing, setEditing] = useState<Partial<MilestoneDto> | null>(null);
  const [deleting, setDeleting] = useState<MilestoneDto | null>(null);
  const list = useQuery({
    queryKey: ['milestones', r, state],
    queryFn: () => api.listMilestones(t, r, state),
  });
  const refresh = () => void qc.invalidateQueries({ queryKey: ['milestones', r] });
  const save = useMutation({
    mutationFn: (m: Partial<MilestoneDto>) => {
      const body = {
        title: m.title!.trim(),
        description: m.description?.trim() || undefined,
        dueOn: m.dueOn ? new Date(m.dueOn).toISOString() : undefined,
      };
      return m.id ? api.updateMilestone(t, r, m.id, body) : api.createMilestone(t, r, body);
    },
    onSuccess: () => {
      setEditing(null);
      refresh();
    },
  });
  const toggle = useMutation({
    mutationFn: (m: MilestoneDto) =>
      api.updateMilestone(t, r, m.id, { state: m.state === 'open' ? 'closed' : 'open' }),
    onSuccess: refresh,
  });
  const del = useMutation({
    mutationFn: (id: number) => api.deleteMilestone(t, r, id),
    onSuccess: () => {
      setDeleting(null);
      refresh();
    },
  });
  return (
    <div className="container-narrow py-6">
      <PageHeader
        title="Milestones"
        actions={
          canWrite && (
            <Button variant="primary" onClick={() => setEditing({})}>
              New milestone
            </Button>
          )
        }
      />
      <SegmentedControl
        label="Milestone state"
        value={state}
        onChange={setState}
        options={[
          { value: 'open', label: 'Open' },
          { value: 'closed', label: 'Closed' },
        ]}
      />
      <div className="mt-3">
        {list.isPending ? (
          <SkeletonRows />
        ) : list.error ? (
          <ErrorState error={list.error} />
        ) : list.data.length === 0 ? (
          <Box>
            <Blankslate icon={MilestoneIcon} title={`No ${state} milestones`}>
              Group issues into goals such as “Q3 ransomware coverage”.
            </Blankslate>
          </Box>
        ) : (
          <Box>
            {list.data.map((m) => {
              const total = m.openIssues + m.closedIssues;
              return (
                <div key={m.id} className="box-row grid gap-3 md:grid-cols-[1fr_260px]">
                  <div>
                    <p className="text-lg font-semibold">{m.title}</p>
                    <p className="text-xs text-muted">
                      {m.dueOn ? `Due ${formatDate(m.dueOn)}` : 'No due date'}
                    </p>
                    {m.description && <p className="mt-1 text-sm text-muted">{m.description}</p>}
                  </div>
                  <div className="space-y-2">
                    <ProgressBar
                      value={m.closedIssues}
                      max={Math.max(total, 1)}
                      label={`${m.title} progress`}
                    />
                    <p className="text-xs text-muted">
                      {total ? Math.round((m.closedIssues / total) * 100) : 0}% complete · {m.openIssues} open
                      · {m.closedIssues} closed
                    </p>
                    {canWrite && (
                      <div className="flex gap-3 text-xs">
                        <button
                          type="button"
                          className="link"
                          onClick={() => setEditing({ ...m, dueOn: m.dueOn?.slice(0, 10) ?? null })}
                        >
                          Edit
                        </button>
                        <button type="button" className="link" onClick={() => toggle.mutate(m)}>
                          {m.state === 'open' ? 'Close' : 'Reopen'}
                        </button>
                        <button
                          type="button"
                          className="text-danger hover:underline"
                          onClick={() => setDeleting(m)}
                        >
                          Delete
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </Box>
        )}
      </div>
      <Dialog
        open={!!editing}
        onOpenChange={(o) => !o && setEditing(null)}
        title={editing?.id ? 'Edit milestone' : 'New milestone'}
        footer={
          <>
            <Button onClick={() => setEditing(null)}>Cancel</Button>
            <Button
              variant="primary"
              disabled={!editing?.title?.trim()}
              loading={save.isPending}
              onClick={() => editing && save.mutate(editing)}
            >
              Save
            </Button>
          </>
        }
      >
        {editing && (
          <div className="space-y-4">
            <Field label="Title" required>
              <Input
                value={editing.title ?? ''}
                onChange={(e) => setEditing({ ...editing, title: e.target.value })}
                autoFocus
              />
            </Field>
            <Field label="Due date">
              <Input
                type="date"
                value={editing.dueOn ?? ''}
                onChange={(e) => setEditing({ ...editing, dueOn: e.target.value || null })}
              />
            </Field>
            <Field label="Description">
              <Textarea
                value={editing.description ?? ''}
                onChange={(e) => setEditing({ ...editing, description: e.target.value })}
              />
            </Field>
            {save.error ? <ErrorState error={save.error} /> : null}
          </div>
        )}
      </Dialog>
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Delete milestone ${deleting?.title}?`}
        confirmLabel="Delete"
        danger
        pending={del.isPending}
        error={del.error}
        onConfirm={() => deleting && del.mutate(deleting.id)}
      />
      {toggle.error ? <ErrorState error={toggle.error} className="mt-3" /> : null}
      {canWrite && (
        <p className="mt-4 text-xs text-muted">
          <Label>Tip</Label> Assign milestones from an issue’s sidebar.
        </p>
      )}
    </div>
  );
}
