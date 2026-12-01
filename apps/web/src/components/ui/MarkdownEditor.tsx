import { clsx } from 'clsx';
import { useState } from 'react';
import { Markdown } from './Markdown';

/** Write / Preview tabs over a textarea (GitHub comment box). */
export function MarkdownEditor({
  value,
  onChange,
  placeholder = 'Leave a comment',
  rows = 6,
  label = 'Comment',
  autoFocus,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  rows?: number;
  label?: string;
  autoFocus?: boolean;
}) {
  const [tab, setTab] = useState<'write' | 'preview'>('write');
  return (
    <div className="overflow-hidden rounded-md border border-default bg-surface focus-within:border-brand focus-within:ring-2 focus-within:ring-brand/25">
      <div
        className="flex gap-1 border-b border-default bg-subtle px-2 pt-2"
        role="tablist"
        aria-label={`${label} editor`}
      >
        {(['write', 'preview'] as const).map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={clsx(
              '-mb-px rounded-t-md border px-3 py-1.5 text-sm capitalize',
              tab === t
                ? 'border-default border-b-surface bg-surface font-semibold'
                : 'border-transparent text-muted hover:text-fg',
            )}
          >
            {t}
          </button>
        ))}
      </div>
      {tab === 'write' ? (
        <textarea
          aria-label={label}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          rows={rows}
          autoFocus={autoFocus}
          className="block w-full resize-y bg-surface px-3 py-2 text-sm leading-relaxed outline-none placeholder:text-faint"
        />
      ) : (
        <div className="min-h-[120px] px-3 py-2">
          <Markdown source={value} />
        </div>
      )}
      <p className="border-t border-default px-3 py-1.5 text-xs text-muted">Markdown is supported.</p>
    </div>
  );
}
