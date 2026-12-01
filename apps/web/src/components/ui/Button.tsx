import type { Icon } from '@primer/octicons-react';
import { clsx } from 'clsx';
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Link, type LinkProps } from 'react-router';
import { Spinner } from './Feedback';

export type ButtonVariant = 'primary' | 'default' | 'danger' | 'invisible' | 'outline' | 'accent';
export type ButtonSize = 'sm' | 'md' | 'lg';

const base =
  'inline-flex select-none items-center justify-center gap-2 whitespace-nowrap rounded-md border font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-55 aria-disabled:cursor-not-allowed aria-disabled:opacity-55';

const variants: Record<ButtonVariant, string> = {
  primary: 'border-transparent bg-brand text-on-emphasis shadow-sm hover:bg-brand-hover',
  accent: 'border-transparent bg-emphasis text-canvas hover:opacity-90',
  default: 'border-default bg-subtle text-fg shadow-sm hover:border-faint/40 hover:bg-inset',
  outline: 'border-default bg-transparent text-brand-fg hover:border-brand hover:bg-brand-subtle',
  danger:
    'border-default bg-subtle text-danger shadow-sm hover:border-danger hover:bg-danger hover:text-white',
  invisible: 'border-transparent bg-transparent text-fg hover:bg-subtle',
};

const sizes: Record<ButtonSize, string> = {
  sm: 'h-7 px-2.5 text-xs',
  md: 'h-8 px-3 text-sm',
  lg: 'h-10 px-4 text-[15px]',
};

export function buttonClass(variant: ButtonVariant = 'default', size: ButtonSize = 'md', extra?: string) {
  return clsx(base, variants[variant], sizes[size], extra);
}

interface CommonProps {
  variant?: ButtonVariant;
  size?: ButtonSize;
  leadingIcon?: Icon;
  trailingIcon?: Icon;
  count?: number | string;
  block?: boolean;
  children?: ReactNode;
}

export interface ButtonProps extends CommonProps, Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  loading?: boolean;
}

function Inner({
  leadingIcon: Lead,
  trailingIcon: Trail,
  count,
  children,
  loading,
}: CommonProps & { loading?: boolean }) {
  return (
    <>
      {loading ? <Spinner size={14} /> : Lead ? <Lead size={16} className="shrink-0 text-muted" /> : null}
      {children}
      {count !== undefined && (
        <span className="rounded-full bg-canvas/60 px-1.5 text-xs leading-[18px] text-fg">{count}</span>
      )}
      {Trail ? <Trail size={16} className="shrink-0 text-muted" /> : null}
    </>
  );
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'default', size = 'md', block, className, loading, disabled, type = 'button', ...rest },
  ref,
) {
  const { leadingIcon, trailingIcon, count, children, ...native } = rest;
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={buttonClass(variant, size, clsx(block && 'w-full', className))}
      {...native}
    >
      <Inner leadingIcon={leadingIcon} trailingIcon={trailingIcon} count={count} loading={loading}>
        {children}
      </Inner>
    </button>
  );
});

export interface ButtonLinkProps extends CommonProps, Omit<LinkProps, 'children'> {}

export function ButtonLink({ variant = 'default', size = 'md', block, className, ...rest }: ButtonLinkProps) {
  const { leadingIcon, trailingIcon, count, children, ...link } = rest;
  return (
    <Link className={buttonClass(variant, size, clsx(block && 'w-full', className))} {...link}>
      <Inner leadingIcon={leadingIcon} trailingIcon={trailingIcon} count={count}>
        {children}
      </Inner>
    </Link>
  );
}

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  icon: Icon;
  label: string;
  variant?: ButtonVariant;
  size?: ButtonSize;
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { icon: I, label, variant = 'default', size = 'md', className, type = 'button', ...rest },
  ref,
) {
  const square = size === 'sm' ? 'w-7 px-0' : size === 'lg' ? 'w-10 px-0' : 'w-8 px-0';
  return (
    <button
      ref={ref}
      type={type}
      aria-label={label}
      title={label}
      className={buttonClass(variant, size, clsx(square, className))}
      {...rest}
    >
      <I size={16} className="text-muted" />
    </button>
  );
});
