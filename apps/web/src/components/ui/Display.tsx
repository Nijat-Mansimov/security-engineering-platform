import {
  GitMergeIcon,
  GitPullRequestClosedIcon,
  GitPullRequestIcon,
  IssueClosedIcon,
  IssueOpenedIcon,
  type Icon,
} from '@primer/octicons-react';
import { clsx } from 'clsx';
import type { ReactNode } from 'react';
import { absoluteTime, initials, relativeTime } from '@/lib/format';

export type Tone = 'neutral' | 'brand' | 'success' | 'warning' | 'danger' | 'info' | 'done' | 'accent';

const toneCls: Record<Tone, string> = {
  neutral: 'border-default text-muted',
  brand: 'border-brand/40 text-brand-fg bg-brand-subtle',
  success: 'border-success/40 text-success bg-success-subtle',
  warning: 'border-warning/40 text-warning bg-warning-subtle',
  danger: 'border-danger/40 text-danger bg-danger-subtle',
  info: 'border-info/40 text-info bg-info-subtle',
  done: 'border-done/40 text-done bg-done-subtle',
  accent: 'border-accent/40 text-accent bg-accent-subtle',
};

/** GitHub-style rounded label ("Public", "Required", status chips). */
export function Label({
  tone = 'neutral',
  icon: I,
  children,
  className,
  title,
}: {
  tone?: Tone;
  icon?: Icon;
  children: ReactNode;
  className?: string;
  title?: string;
}) {
  return (
    <span
      title={title}
      className={clsx(
        'inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 text-xs font-medium leading-5',
        toneCls[tone],
        className,
      )}
    >
      {I && <I size={12} />}
      {children}
    </span>
  );
}

export function Counter({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span
      className={clsx('rounded-full bg-subtle px-1.5 text-xs font-medium leading-[18px] text-fg', className)}
    >
      {children}
    </span>
  );
}

const AVATAR_TONES = ['bg-brand', 'bg-accent', 'bg-info', 'bg-done', 'bg-success', 'bg-danger'];

export function Avatar({
  name,
  size = 20,
  square,
  className,
}: {
  name: string;
  size?: number;
  square?: boolean;
  className?: string;
}) {
  const hash = [...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
  return (
    <span
      aria-hidden
      style={{ width: size, height: size, fontSize: Math.max(9, size * 0.4) }}
      className={clsx(
        'inline-flex shrink-0 select-none items-center justify-center font-semibold text-white',
        square ? 'rounded-md' : 'rounded-full',
        AVATAR_TONES[hash % AVATAR_TONES.length],
        className,
      )}
    >
      {initials(name) || '?'}
    </span>
  );
}

export function RelativeTime({ iso, className }: { iso: string | null | undefined; className?: string }) {
  if (!iso) return <span className={className}>—</span>;
  return (
    <time dateTime={iso} title={absoluteTime(iso)} className={className}>
      {relativeTime(iso)}
    </time>
  );
}

type PrState = 'open' | 'closed' | 'merged' | 'draft';
const stateMeta: Record<PrState, { tone: string; icon: Icon; label: string }> = {
  open: { tone: 'bg-success text-white', icon: GitPullRequestIcon, label: 'Open' },
  draft: { tone: 'bg-faint text-white', icon: GitPullRequestIcon, label: 'Draft' },
  closed: { tone: 'bg-danger text-white', icon: GitPullRequestClosedIcon, label: 'Closed' },
  merged: { tone: 'bg-done text-white', icon: GitMergeIcon, label: 'Merged' },
};

/** Large filled state badge used in PR and issue headers. */
export function StateLabel({ state, kind = 'pull' }: { state: PrState; kind?: 'pull' | 'issue' }) {
  const meta = stateMeta[state];
  const I = kind === 'issue' ? (state === 'open' ? IssueOpenedIcon : IssueClosedIcon) : meta.icon;
  const tone = kind === 'issue' && state === 'closed' ? 'bg-done text-white' : meta.tone;
  return (
    <span
      className={clsx('inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-sm font-medium', tone)}
    >
      <I size={16} />
      {meta.label}
    </span>
  );
}

export function ProgressBar({
  value,
  max,
  tone = 'brand',
  label,
}: {
  value: number;
  max: number;
  tone?: 'brand' | 'warning' | 'danger';
  label?: string;
}) {
  const pct = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 0;
  const toneBg = { brand: 'bg-brand', warning: 'bg-warning', danger: 'bg-danger' }[tone];
  const color = pct >= 100 ? 'bg-danger' : pct >= 80 ? 'bg-warning' : toneBg;
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={value}
      className="h-2 w-full overflow-hidden rounded-full bg-subtle"
    >
      <div className={clsx('h-full rounded-full transition-all', color)} style={{ width: `${pct}%` }} />
    </div>
  );
}

/** Bordered list container with an optional header (GitHub "Box"). */
export function Box({
  header,
  footer,
  children,
  className,
}: {
  header?: ReactNode;
  footer?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div className={clsx('box overflow-hidden', className)}>
      {header && (
        <div className="flex items-center gap-3 border-b border-default bg-subtle px-4 py-3 text-sm">
          {header}
        </div>
      )}
      {children}
      {footer && <div className="border-t border-default bg-subtle px-4 py-2.5 text-sm">{footer}</div>}
    </div>
  );
}

export function KeyValue({ items }: { items: { label: ReactNode; value: ReactNode }[] }) {
  return (
    <dl className="grid grid-cols-[minmax(120px,max-content)_1fr] gap-x-6 gap-y-2.5 text-sm">
      {items.map((item, i) => (
        <div key={i} className="contents">
          <dt className="text-muted">{item.label}</dt>
          <dd className="min-w-0 break-words">{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Code({ children }: { children: ReactNode }) {
  return <code className="rounded bg-subtle px-1.5 py-0.5 font-mono text-[12px]">{children}</code>;
}

export function CodeBlock({ code, className, label }: { code: string; className?: string; label?: string }) {
  return (
    <pre
      aria-label={label}
      className={clsx(
        'overflow-x-auto rounded-md border border-default bg-inset p-3 font-mono text-[12.5px] leading-relaxed',
        className,
      )}
    >
      <code>{code}</code>
    </pre>
  );
}
