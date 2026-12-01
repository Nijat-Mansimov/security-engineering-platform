import { ChevronRightIcon, type Icon } from '@primer/octicons-react';
import { clsx } from 'clsx';
import { Fragment, type ReactNode } from 'react';
import { Link, NavLink, useLocation } from 'react-router';
import { Button } from './Button';
import { Counter } from './Display';

export interface NavItem {
  to: string;
  label: string;
  icon?: Icon;
  count?: number | string | null;
  end?: boolean;
  hidden?: boolean;
  /** Extra path prefixes (below `to`) that also mark the item active. */
  activeFor?: string[];
}

/** Horizontal tab bar with an underline on the active item (repo / workspace nav). */
export function UnderlineNav({
  items,
  className,
  label,
}: {
  items: NavItem[];
  className?: string;
  label: string;
}) {
  const { pathname } = useLocation();
  return (
    <nav aria-label={label} className={clsx('-mb-px flex gap-1 overflow-x-auto', className)}>
      {items
        .filter((i) => !i.hidden)
        .map(({ to, label: text, icon: I, count, end, activeFor }) => (
          <NavLink
            key={to}
            to={to}
            end={end}
            className={({ isActive: routeActive }) => {
              const isActive =
                routeActive || (activeFor ?? []).some((p) => pathname.startsWith(`${to}/${p}`));
              return clsx(
                'group relative inline-flex shrink-0 items-center gap-2 rounded-md px-2 py-2 text-sm hover:bg-subtle',
                'after:absolute after:inset-x-1 after:-bottom-[9px] after:h-0.5 after:rounded-full',
                isActive ? 'font-semibold text-fg after:bg-accent' : 'text-fg/85',
              );
            }}
          >
            {I && <I size={16} className="text-muted" />}
            {text}
            {count !== undefined && count !== null && count !== 0 && <Counter>{count}</Counter>}
          </NavLink>
        ))}
    </nav>
  );
}

/** Vertical navigation used by settings pages. Items may be grouped. */
export function SideNav({
  groups,
  label,
}: {
  groups: { title?: string; items: NavItem[] }[];
  label: string;
}) {
  return (
    <nav aria-label={label} className="space-y-4">
      {groups.map((group, gi) => (
        <div key={gi}>
          {group.title && <h3 className="mb-1 px-3 text-xs font-semibold text-muted">{group.title}</h3>}
          <ul className="space-y-0.5">
            {group.items
              .filter((i) => !i.hidden)
              .map(({ to, label: text, icon: I, end }) => (
                <li key={to}>
                  <NavLink
                    to={to}
                    end={end}
                    className={({ isActive }) =>
                      clsx(
                        'relative flex items-center gap-2 rounded-md px-3 py-1.5 text-sm hover:bg-subtle',
                        isActive
                          ? 'bg-subtle font-semibold before:absolute before:-left-2 before:top-1 before:bottom-1 before:w-1 before:rounded-full before:bg-brand'
                          : 'text-fg/85',
                      )
                    }
                  >
                    {I && <I size={16} className="text-muted" />}
                    {text}
                  </NavLink>
                </li>
              ))}
          </ul>
        </div>
      ))}
    </nav>
  );
}

export function Breadcrumbs({ items }: { items: { label: ReactNode; to?: string }[] }) {
  return (
    <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1 text-sm">
      {items.map((item, i) => (
        <Fragment key={i}>
          {i > 0 && <ChevronRightIcon size={12} className="shrink-0 text-faint" />}
          {item.to && i < items.length - 1 ? (
            <Link to={item.to} className="truncate text-muted hover:text-brand-fg hover:underline">
              {item.label}
            </Link>
          ) : (
            <span
              className="truncate font-semibold"
              aria-current={i === items.length - 1 ? 'page' : undefined}
            >
              {item.label}
            </span>
          )}
        </Fragment>
      ))}
    </nav>
  );
}

/** Title row of a page with optional description and actions. */
export function PageHeader({
  title,
  description,
  actions,
  className,
  border = true,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
  border?: boolean;
}) {
  return (
    <div
      className={clsx(
        'mb-5 flex flex-wrap items-start justify-between gap-3',
        border && 'border-b border-default pb-4',
        className,
      )}
    >
      <div className="min-w-0">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {description && <p className="mt-1 text-muted">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function SectionHeader({
  title,
  description,
  actions,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h2 className="text-base font-semibold">{title}</h2>
        {description && <p className="text-sm text-muted">{description}</p>}
      </div>
      {actions}
    </div>
  );
}

/** "Load more" for cursor-paginated lists (TanStack useInfiniteQuery). */
export function LoadMore({
  hasNextPage,
  isFetchingNextPage,
  fetchNextPage,
}: {
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  fetchNextPage: () => void;
}) {
  if (!hasNextPage) return null;
  return (
    <div className="flex justify-center py-3">
      <Button onClick={fetchNextPage} loading={isFetchingNextPage}>
        Load more
      </Button>
    </div>
  );
}

/** Segmented filter (e.g. Open / Closed). */
export function SegmentedControl<T extends string>({
  value,
  onChange,
  options,
  label,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: ReactNode; icon?: Icon }[];
  label: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex items-center gap-1">
      {options.map(({ value: v, label: text, icon: I }) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={value === v}
          onClick={() => onChange(v)}
          className={clsx(
            'inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-sm',
            value === v ? 'font-semibold text-fg' : 'text-muted hover:text-fg',
          )}
        >
          {I && <I size={16} />}
          {text}
        </button>
      ))}
    </div>
  );
}
