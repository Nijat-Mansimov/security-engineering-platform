import {
  CheckCircleFillIcon,
  CheckIcon,
  CommentIcon,
  FileDiffIcon,
  GitMergeIcon,
  GitPullRequestClosedIcon,
  GitPullRequestIcon,
  PencilIcon,
  XCircleFillIcon,
} from '@primer/octicons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { clsx } from 'clsx';
import { useState } from 'react';
import { Link, NavLink, useNavigate, useParams, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { Button, ButtonLink } from '@/components/ui/Button';
import { Avatar, Box, Counter, Label, RelativeTime, StateLabel } from '@/components/ui/Display';
import { Blankslate, ErrorState, Flash, PageSpinner, SkeletonRows } from '@/components/ui/Feedback';
import { Field, Input, Select } from '@/components/ui/Form';
import { Markdown } from '@/components/ui/Markdown';
import { MarkdownEditor } from '@/components/ui/MarkdownEditor';
import { LoadMore, PageHeader, SegmentedControl } from '@/components/ui/Navigation';
import { isStatus } from '@/lib/api/client';
import type { CommentDto, PullRequestDto, ReviewDto } from '@/lib/api/types';
import { useAuth } from '@/lib/auth/AuthProvider';
import { shortSha } from '@/lib/format';
import { useCursorList } from '@/lib/useCursorList';
import { DiffView } from './RepoFilePages';
import { useRepo } from './useRepository';

const prState = (pr: PullRequestDto) =>
  pr.state === 'merged' ? 'merged' : pr.state === 'closed' ? 'closed' : 'open';

function PrIcon({ pr }: { pr: PullRequestDto }) {
  const s = prState(pr);
  if (s === 'merged') return <GitMergeIcon size={16} className="mt-0.5 text-done" />;
  if (s === 'closed') return <GitPullRequestClosedIcon size={16} className="mt-0.5 text-danger" />;
  return <GitPullRequestIcon size={16} className="mt-0.5 text-success" />;
}

export function PullsPage() {
  const { t, r, canWrite } = useRepo();
  const { api } = useAuth();
  const [state, setState] = useState<'open' | 'closed' | 'all'>('open');
  const list = useCursorList(['pulls', r, state], (cursor) =>
    api.listPullRequests(t, r, { limit: 25, cursor, state }),
  );
  return (
    <div className="container-app py-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          label="Pull request state"
          value={state}
          onChange={setState}
          options={[
            { value: 'open', label: 'Open', icon: GitPullRequestIcon },
            { value: 'closed', label: 'Closed', icon: CheckIcon },
            { value: 'all', label: 'All' },
          ]}
        />
        {canWrite && (
          <ButtonLink to="new" variant="primary">
            New pull request
          </ButtonLink>
        )}
      </div>
      {list.isPending ? (
        <SkeletonRows rows={5} />
      ) : list.error ? (
        <ErrorState error={list.error} />
      ) : list.items.length === 0 ? (
        <Box>
          <Blankslate
            icon={GitPullRequestIcon}
            title={state === 'open' ? 'No open pull requests' : 'No pull requests'}
          >
            Pull requests let your team review rule changes before they reach the default branch.
          </Blankslate>
        </Box>
      ) : (
        <Box>
          {list.items.map((pr) => (
            <div key={pr.number} className="box-row flex gap-3 hover:bg-subtle/60">
              <PrIcon pr={pr} />
              <div className="min-w-0 flex-1">
                <Link to={String(pr.number)} className="font-semibold hover:text-brand-fg">
                  {pr.title}
                </Link>
                <p className="mt-0.5 text-xs text-muted">
                  #{pr.number} opened <RelativeTime iso={pr.createdAt} /> by {pr.author.username} ·{' '}
                  <span className="font-mono">{pr.head}</span> → <span className="font-mono">{pr.base}</span>
                </p>
              </div>
              {prState(pr) === 'merged' && <Label tone="done">Merged</Label>}
            </div>
          ))}
        </Box>
      )}
      <LoadMore {...list.loadMore} />
    </div>
  );
}

export function NewPullPage() {
  const { repository, t, r } = useRepo();
  const { api } = useAuth();
  const navigate = useNavigate();
  const branches = useQuery({
    queryKey: ['branches', r],
    queryFn: () => api.listBranches(t, r, { limit: 100 }),
  });
  const others = (branches.data?.items ?? []).filter((b) => b.name !== repository.defaultBranch);
  // "Add file" on a new branch links here with ?head=&base=&title= prefilled.
  const [params] = useSearchParams();
  const [base, setBase] = useState(params.get('base') ?? repository.defaultBranch);
  const [head, setHead] = useState(params.get('head') ?? '');
  const [title, setTitle] = useState(params.get('title') ?? '');
  const [body, setBody] = useState('');
  const effectiveHead = head || others[0]?.name || '';
  const create = useMutation({
    mutationFn: () =>
      api.createPullRequest(t, r, {
        title: title.trim(),
        body: body.trim() || undefined,
        head: effectiveHead,
        base,
      }),
    onSuccess: (pr) => navigate(`../${pr.number}`, { relative: 'path' }),
  });
  if (branches.isPending) return <PageSpinner />;
  return (
    <div className="container-narrow py-6">
      <PageHeader
        title="Open a pull request"
        description="Propose rule changes from a branch. Reviewers approve them before merge."
      />
      {others.length === 0 ? (
        <Flash variant="info" title="Push a branch first">
          Create a branch with your changes (<code className="font-mono">git push origin my-branch</code>) or{' '}
          <Link to="../../branches" relative="path" className="link">
            create one here
          </Link>
          .
        </Flash>
      ) : (
        <div className="space-y-5">
          <div className="box flex flex-wrap items-center gap-2 p-3">
            <GitPullRequestIcon size={16} className="text-muted" />
            <Select
              className="w-auto"
              value={base}
              onChange={(e) => setBase(e.target.value)}
              aria-label="Base branch"
            >
              {(branches.data?.items ?? []).map((b) => (
                <option key={b.name} value={b.name}>
                  base: {b.name}
                </option>
              ))}
            </Select>
            <span className="text-muted">←</span>
            <Select
              className="w-auto"
              value={effectiveHead}
              onChange={(e) => setHead(e.target.value)}
              aria-label="Compare branch"
            >
              {(branches.data?.items ?? []).map((b) => (
                <option key={b.name} value={b.name}>
                  compare: {b.name}
                </option>
              ))}
            </Select>
            {effectiveHead === base && (
              <span className="text-sm text-danger">Choose two different branches</span>
            )}
          </div>
          <Field label="Title" required>
            <Input value={title} onChange={(e) => setTitle(e.target.value)} autoFocus />
          </Field>
          <MarkdownEditor
            value={body}
            onChange={setBody}
            label="Description"
            placeholder="Describe the change, the threat it addresses and how it was tested"
          />
          {create.error ? <ErrorState error={create.error} /> : null}
          <div className="flex justify-end">
            <Button
              variant="primary"
              disabled={!title.trim() || effectiveHead === base}
              loading={create.isPending}
              onClick={() => create.mutate()}
            >
              Create pull request
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

const reviewMeta: Record<string, { label: string; icon: typeof CheckIcon; cls: string }> = {
  APPROVED: { label: 'approved these changes', icon: CheckCircleFillIcon, cls: 'text-success' },
  REQUEST_CHANGES: { label: 'requested changes', icon: XCircleFillIcon, cls: 'text-danger' },
  COMMENT: { label: 'reviewed', icon: CommentIcon, cls: 'text-muted' },
  PENDING: { label: 'started a review', icon: CommentIcon, cls: 'text-muted' },
};

type TimelineItem =
  { kind: 'review'; at: string; review: ReviewDto } | { kind: 'comment'; at: string; comment: CommentDto };

/** Reviews and conversation comments in chronological order. */
function timeline(reviews: ReviewDto[] = [], comments: CommentDto[] = []): TimelineItem[] {
  return [
    ...reviews.map((review) => ({ kind: 'review' as const, at: review.submittedAt, review })),
    ...comments.map((comment) => ({ kind: 'comment' as const, at: comment.createdAt, comment })),
  ].sort((a, b) => a.at.localeCompare(b.at));
}

function CommentItem({ comment }: { comment: CommentDto }) {
  return (
    <div className="relative pl-10">
      <span className="absolute left-0 top-0 rounded-full bg-canvas">
        <Avatar name={comment.author.username} size={24} />
      </span>
      <div className="box min-w-0">
        <div className="border-b border-default bg-subtle px-4 py-2 text-sm">
          <strong>{comment.author.username}</strong> commented{' '}
          <RelativeTime iso={comment.createdAt} className="text-muted" />
        </div>
        <div className="p-4">
          <Markdown source={comment.body} />
        </div>
      </div>
    </div>
  );
}

function ReviewItem({ review }: { review: ReviewDto }) {
  const meta = reviewMeta[review.state] ?? reviewMeta.COMMENT!;
  const I = meta.icon;
  return (
    <div className="relative pl-10">
      <span className="absolute left-2 top-1 flex h-6 w-6 items-center justify-center rounded-full bg-surface">
        <I size={16} className={meta.cls} />
      </span>
      <p className="text-sm">
        <strong>{review.author.username}</strong> {meta.label}{' '}
        <RelativeTime iso={review.submittedAt} className="text-muted" />
        {review.stale && (
          <Label className="ml-2" tone="warning">
            Outdated
          </Label>
        )}
      </p>
      {(review.body || review.comments.length > 0) && (
        <div className="box mt-2">
          {review.body && (
            <div className="p-3">
              <Markdown source={review.body} />
            </div>
          )}
          {review.comments.map((c) => (
            <div key={c.id} className="border-t border-default p-3 text-sm first:border-t-0">
              <p className="mb-1 font-mono text-xs text-muted">
                {c.path}
                {c.line ? `:${c.line}` : ''}
              </p>
              <Markdown source={c.body} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function PrHeader({ pr, onEdit }: { pr: PullRequestDto; onEdit?: () => void }) {
  return (
    <div className="border-b border-default pb-4">
      <div className="flex flex-wrap items-start gap-2">
        <h1 className="min-w-0 flex-1 text-[26px] font-normal leading-tight">
          {pr.title} <span className="text-muted">#{pr.number}</span>
        </h1>
        {onEdit && (
          <Button size="sm" leadingIcon={PencilIcon} onClick={onEdit}>
            Edit
          </Button>
        )}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
        <StateLabel state={prState(pr)} />
        <span className="text-muted">
          <strong className="text-fg">{pr.author.username}</strong>{' '}
          {pr.state === 'merged'
            ? `merged ${pr.mergedBy ? `(by ${pr.mergedBy.username})` : ''}`
            : 'wants to merge'}{' '}
          into <code className="rounded bg-brand-subtle px-1 font-mono text-brand-fg">{pr.base}</code> from{' '}
          <code className="rounded bg-brand-subtle px-1 font-mono text-brand-fg">{pr.head}</code>
        </span>
      </div>
    </div>
  );
}

export function PullDetailPage({ tab = 'conversation' }: { tab?: 'conversation' | 'files' }) {
  const { t, r, canWrite } = useRepo();
  const { number = '0' } = useParams();
  const n = Number(number);
  const { api, me } = useAuth();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState('');
  const [reviewBody, setReviewBody] = useState('');
  const [fileComments, setFileComments] = useState<Record<string, string>>({});
  const [method, setMethod] = useState<'merge' | 'squash' | 'rebase'>('merge');
  const pr = useQuery({ queryKey: ['pull', r, n], queryFn: () => api.getPullRequest(t, r, n) });
  const reviews = useQuery({
    queryKey: ['reviews', r, n],
    queryFn: () => api.listPullRequestReviews(t, r, n),
  });
  const comments = useQuery({
    queryKey: ['pull-comments', r, n],
    queryFn: () => api.listIssueComments(t, r, n),
  });
  const [comment, setComment] = useState('');
  const addComment = useMutation({
    mutationFn: () => api.createIssueComment(t, r, n, { body: comment.trim() }),
    onSuccess: () => {
      setComment('');
      void qc.invalidateQueries({ queryKey: ['pull-comments', r, n] });
    },
  });
  const diff = useQuery({
    queryKey: ['pull-diff', r, n],
    queryFn: () => api.getPullRequestDiff(t, r, n),
    enabled: tab === 'files',
  });
  const files = useCursorList(['pull-files', r, n], (cursor) =>
    api.listPullRequestFiles(t, r, n, { limit: 100, cursor }),
  );
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['pull', r, n] });
    void qc.invalidateQueries({ queryKey: ['reviews', r, n] });
    void qc.invalidateQueries({ queryKey: ['pull-comments', r, n] });
    void qc.invalidateQueries({ queryKey: ['pull-diff', r, n] });
    void qc.invalidateQueries({ queryKey: ['pulls', r] });
  };
  const update = useMutation({
    mutationFn: (body: { title?: string; state?: 'open' | 'closed' }) => api.updatePullRequest(t, r, n, body),
    onSuccess: () => {
      setEditing(false);
      refresh();
    },
  });
  const review = useMutation({
    mutationFn: (event: 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT') =>
      api.createPullRequestReview(t, r, n, {
        event,
        body: reviewBody.trim() || undefined,
        comments: Object.entries(fileComments)
          .filter(([, body]) => body.trim())
          .map(([path, body]) => ({ path, body: body.trim() })),
      }),
    onSuccess: () => {
      toast.success('Review submitted');
      setReviewBody('');
      setFileComments({});
      refresh();
    },
  });
  const merge = useMutation({
    mutationFn: () => api.mergePullRequest(t, r, n, { method }),
    onSuccess: () => {
      toast.success('Pull request merged');
      refresh();
    },
  });
  if (pr.isPending) return <PageSpinner />;
  if (pr.error)
    return (
      <div className="container-app py-6">
        <ErrorState error={pr.error} />
      </div>
    );
  const p = pr.data;
  const isAuthor = p.author.id === me?.id;
  const approvals = (reviews.data ?? []).filter((rv) => rv.state === 'APPROVED' && !rv.stale).length;
  const changesRequested = (reviews.data ?? []).some((rv) => rv.state === 'REQUEST_CHANGES' && !rv.stale);
  const pendingFileComments = Object.values(fileComments).filter((v) => v.trim()).length;
  return (
    <div className="container-app py-6">
      {editing ? (
        <div className="flex gap-2 border-b border-default pb-4">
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
        <PrHeader
          pr={p}
          onEdit={
            canWrite && p.state === 'open'
              ? () => {
                  setTitle(p.title);
                  setEditing(true);
                }
              : undefined
          }
        />
      )}
      <nav aria-label="Pull request" className="mt-4 flex gap-1 border-b border-default">
        {[
          {
            to: `../${n}`,
            label: 'Conversation',
            icon: CommentIcon,
            count: (reviews.data?.length ?? 0) + (comments.data?.length ?? 0),
            end: true,
          },
          { to: `../${n}/files`, label: 'Files changed', icon: FileDiffIcon, count: files.items.length },
        ].map((item) => (
          <NavLink
            key={item.label}
            to={item.to}
            relative="path"
            end={item.end}
            className={({ isActive }) =>
              clsx(
                '-mb-px inline-flex items-center gap-2 border-b-2 px-3 py-2 text-sm',
                isActive || (tab === 'files') === (item.label !== 'Conversation')
                  ? 'border-accent font-semibold'
                  : 'border-transparent text-muted hover:text-fg',
              )
            }
          >
            <item.icon size={16} className="text-muted" /> {item.label}{' '}
            {item.count ? <Counter>{item.count}</Counter> : null}
          </NavLink>
        ))}
      </nav>

      <div className="mt-6 grid gap-8 lg:grid-cols-[1fr_260px]">
        <div className="min-w-0 space-y-6">
          {tab === 'files' ? (
            <>
              {diff.isPending ? (
                <SkeletonRows />
              ) : diff.error ? (
                <ErrorState error={diff.error} />
              ) : (
                <DiffView
                  diff={diff.data.diff}
                  truncated={diff.data.truncated}
                  footer={(f) =>
                    p.state === 'open' ? (
                      <div className="border-t border-default p-3">
                        <Input
                          placeholder="Add a file comment to your review…"
                          value={fileComments[f.path] ?? ''}
                          onChange={(e) => setFileComments({ ...fileComments, [f.path]: e.target.value })}
                          aria-label={`Comment on ${f.path}`}
                        />
                      </div>
                    ) : null
                  }
                />
              )}
              {pendingFileComments > 0 && (
                <Flash variant="info">
                  {pendingFileComments} file comment(s) will be submitted with your review on the Conversation
                  tab.
                </Flash>
              )}
            </>
          ) : (
            <>
              <div className="flex gap-3">
                <Avatar name={p.author.username} size={36} />
                <div className="box min-w-0 flex-1">
                  <div className="border-b border-default bg-subtle px-4 py-2 text-sm">
                    <strong>{p.author.username}</strong> opened <RelativeTime iso={p.createdAt} />
                  </div>
                  <div className="p-4">
                    <Markdown source={p.body} />
                  </div>
                </div>
              </div>
              <div className="relative space-y-5 before:absolute before:bottom-0 before:left-5 before:top-0 before:w-0.5 before:bg-default">
                {timeline(reviews.data, comments.data).map((item) =>
                  item.kind === 'review' ? (
                    <ReviewItem key={`r${item.review.id}`} review={item.review} />
                  ) : (
                    <CommentItem key={`c${item.comment.id}`} comment={item.comment} />
                  ),
                )}
              </div>
              {comments.error ? <ErrorState error={comments.error} /> : null}
              <div className="box p-4">
                <MarkdownEditor
                  value={comment}
                  onChange={setComment}
                  label="Add a comment"
                  placeholder="Leave a comment"
                  rows={3}
                />
                {addComment.error ? <ErrorState error={addComment.error} className="mt-3" /> : null}
                <div className="mt-3 flex justify-end">
                  <Button
                    onClick={() => addComment.mutate()}
                    disabled={!comment.trim()}
                    loading={addComment.isPending}
                  >
                    Comment
                  </Button>
                </div>
              </div>
            </>
          )}

          {p.state === 'open' && (
            <div className="box p-4">
              <h2 className="mb-3 font-semibold">Review</h2>
              {isAuthor && (
                <p className="mb-3 text-sm text-muted">
                  Authors cannot approve their own pull request; you can still comment.
                </p>
              )}
              <MarkdownEditor
                value={reviewBody}
                onChange={setReviewBody}
                label="Review comment"
                placeholder="Summarise your review"
                rows={4}
              />
              {pendingFileComments > 0 && (
                <p className="mt-2 text-sm text-muted">
                  {pendingFileComments} file comment(s) will be included.
                </p>
              )}
              {review.error ? <ErrorState error={review.error} className="mt-3" /> : null}
              <div className="mt-3 flex flex-wrap justify-end gap-2">
                <Button
                  loading={review.isPending && review.variables === 'COMMENT'}
                  onClick={() => review.mutate('COMMENT')}
                  disabled={!reviewBody.trim() && !pendingFileComments}
                >
                  Comment
                </Button>
                {!isAuthor && (
                  <>
                    <Button
                      variant="danger"
                      loading={review.isPending && review.variables === 'REQUEST_CHANGES'}
                      onClick={() => review.mutate('REQUEST_CHANGES')}
                    >
                      Request changes
                    </Button>
                    <Button
                      variant="primary"
                      loading={review.isPending && review.variables === 'APPROVE'}
                      onClick={() => review.mutate('APPROVE')}
                    >
                      Approve
                    </Button>
                  </>
                )}
              </div>
            </div>
          )}

          {p.state === 'open' && canWrite && (
            <div
              className={clsx(
                'box border-l-4 p-4',
                p.mergeable && !changesRequested ? 'border-l-success' : 'border-l-warning',
              )}
            >
              <div className="flex flex-wrap items-center gap-3">
                <GitMergeIcon size={24} className={p.mergeable ? 'text-success' : 'text-warning'} />
                <div className="min-w-0 flex-1">
                  <p className="font-semibold">
                    {p.mergeable
                      ? changesRequested
                        ? 'Changes were requested'
                        : 'This branch has no conflicts'
                      : 'This branch cannot be merged automatically'}
                  </p>
                  <p className="text-sm text-muted">
                    {approvals} approval{approvals === 1 ? '' : 's'} · branch protection rules are enforced on
                    merge
                  </p>
                </div>
                <Select
                  className="w-auto"
                  value={method}
                  onChange={(e) => setMethod(e.target.value as typeof method)}
                  aria-label="Merge method"
                >
                  <option value="merge">Create a merge commit</option>
                  <option value="squash">Squash and merge</option>
                  <option value="rebase">Rebase and merge</option>
                </Select>
                <Button
                  variant="primary"
                  disabled={!p.mergeable}
                  loading={merge.isPending}
                  onClick={() => merge.mutate()}
                >
                  Merge pull request
                </Button>
              </div>
              {merge.error ? (
                <ErrorState
                  error={merge.error}
                  className="mt-3"
                  title={
                    isStatus(merge.error, 409) || isStatus(merge.error, 422) ? 'Merge blocked' : undefined
                  }
                />
              ) : null}
            </div>
          )}
          {p.state === 'merged' && (
            <Flash variant="success" title="Pull request merged">
              Merged as <code className="font-mono">{shortSha(p.mergeCommitSha)}</code>{' '}
              <RelativeTime iso={p.mergedAt} />. Rules on {p.base} are re-indexed automatically.
            </Flash>
          )}
        </div>
        <aside className="space-y-5 text-sm">
          <section>
            <h3 className="mb-2 font-semibold text-muted">Reviewers</h3>
            {(reviews.data ?? []).length === 0 ? (
              <p className="text-muted">No reviews yet</p>
            ) : (
              <ul className="space-y-1.5">
                {[...new Map((reviews.data ?? []).map((rv) => [rv.author.username, rv])).values()].map(
                  (rv) => {
                    const m = reviewMeta[rv.state] ?? reviewMeta.COMMENT!;
                    return (
                      <li key={rv.author.username} className="flex items-center gap-2">
                        <Avatar name={rv.author.username} size={20} /> {rv.author.username}
                        <m.icon size={14} className={clsx('ml-auto', m.cls)} />
                      </li>
                    );
                  },
                )}
              </ul>
            )}
          </section>
          {canWrite && p.state !== 'merged' && (
            <section className="border-t border-default pt-4">
              <Button
                block
                leadingIcon={p.state === 'open' ? GitPullRequestClosedIcon : GitPullRequestIcon}
                loading={update.isPending}
                onClick={() => update.mutate({ state: p.state === 'open' ? 'closed' : 'open' })}
              >
                {p.state === 'open' ? 'Close pull request' : 'Reopen pull request'}
              </Button>
              {update.error ? <ErrorState error={update.error} className="mt-2" /> : null}
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}

export const PullFilesPage = () => <PullDetailPage tab="files" />;
