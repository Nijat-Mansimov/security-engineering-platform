import { SearchIcon } from '@primer/octicons-react';
import { clsx } from 'clsx';
import {
  forwardRef,
  useId,
  type InputHTMLAttributes,
  type ReactElement,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
  cloneElement,
  isValidElement,
} from 'react';
import { isApiError } from '@/lib/api/client';

/** An explicit width class (w-auto, w-[240px], …) replaces the default full width. */
const withWidth = (className?: string) => (/(^|\s)(sm:|md:|lg:)?w-/.test(className ?? '') ? '' : 'w-full');

const control =
  'rounded-md border border-default bg-surface px-3 text-sm text-fg shadow-sm placeholder:text-faint focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/25 disabled:cursor-not-allowed disabled:bg-subtle disabled:text-muted aria-[invalid=true]:border-danger';

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input(
  { className, ...rest },
  ref,
) {
  return <input ref={ref} className={clsx(control, withWidth(className), 'h-8', className)} {...rest} />;
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(
  function Textarea({ className, rows = 4, ...rest }, ref) {
    return (
      <textarea
        ref={ref}
        rows={rows}
        className={clsx(control, withWidth(className), 'py-2 leading-relaxed', className)}
        {...rest}
      />
    );
  },
);

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(function Select(
  { className, children, ...rest },
  ref,
) {
  return (
    <select
      ref={ref}
      className={clsx(control, withWidth(className), 'h-8 appearance-none bg-no-repeat pr-8', className)}
      {...rest}
    >
      {children}
    </select>
  );
});

export function SearchInput({
  className,
  ...rest
}: InputHTMLAttributes<HTMLInputElement> & { className?: string }) {
  return (
    <div className={clsx('relative', className)}>
      <SearchIcon
        size={16}
        className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted"
      />
      <Input type="search" className="pl-8" {...rest} />
    </div>
  );
}

export function Checkbox({
  label,
  description,
  className,
  ...rest
}: InputHTMLAttributes<HTMLInputElement> & { label: ReactNode; description?: ReactNode }) {
  const id = useId();
  return (
    <div className={clsx('flex items-start gap-2', className)}>
      <input id={id} type="checkbox" className="mt-0.5 h-4 w-4 accent-[var(--brand)]" {...rest} />
      <label htmlFor={id} className="cursor-pointer">
        <span className="font-medium">{label}</span>
        {description && <span className="block text-xs text-muted">{description}</span>}
      </label>
    </div>
  );
}

/** Label + control + hint/error. Passes id/aria attributes to the child control. */
export function Field({
  label,
  hint,
  error,
  required,
  children,
  className,
}: {
  label: ReactNode;
  hint?: ReactNode;
  error?: string | null;
  required?: boolean;
  children: ReactElement<Record<string, unknown>>;
  className?: string;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  const control = isValidElement(children)
    ? cloneElement(children, {
        id,
        'aria-invalid': error ? true : undefined,
        'aria-describedby': hint || error ? hintId : undefined,
        required,
      })
    : children;
  return (
    <div className={clsx('space-y-1.5', className)}>
      <label htmlFor={id} className="block text-sm font-semibold">
        {label}
        {required && <span className="ml-0.5 text-danger">*</span>}
      </label>
      {control}
      {(error || hint) && (
        <p id={hintId} className={clsx('text-xs', error ? 'text-danger' : 'text-muted')}>
          {error ?? hint}
        </p>
      )}
    </div>
  );
}

/** Maps API validation details to a field (by name). */
export function fieldError(error: unknown, field: string): string | null {
  if (!isApiError(error) || !error.details) return null;
  const hit = error.details.find((d) => d.field === field || d.message?.startsWith(`${field} `));
  return hit?.message ?? null;
}

/** Converts free text to a URL slug the backend accepts. */
export function toSlug(value: string, max = 39): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, max);
}
