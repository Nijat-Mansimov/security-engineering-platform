import {
  AlertIcon,
  CheckCircleIcon,
  CopyIcon,
  InfoIcon,
  StopIcon,
  XIcon,
  type Icon,
} from '@primer/octicons-react';
import { clsx } from 'clsx';
import { useState, type ReactNode } from 'react';
import { isApiError } from '@/lib/api/client';

export function Spinner({ size = 16, className }: { size?: number; className?: string }) {
  return (
    <svg
      role="status"
      aria-label="Loading"
      width={size}
      height={size}
      viewBox="0 0 16 16"
      className={clsx('animate-spin text-muted', className)}
      fill="none"
    >
      <circle cx="8" cy="8" r="6.5" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2" />
      <path d="M14.5 8a6.5 6.5 0 0 0-6.5-6.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={clsx('animate-pulse rounded-md bg-subtle', className)} />;
}

export function SkeletonRows({ rows = 4 }: { rows?: number }) {
  return (
    <div className="box" aria-busy>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="box-row flex items-center gap-3">
          <Skeleton className="h-4 w-4" />
          <Skeleton className="h-4 w-1/3" />
          <Skeleton className="ml-auto h-4 w-20" />
        </div>
      ))}
    </div>
  );
}

export function PageSpinner({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="flex min-h-[40vh] items-center justify-center gap-2 text-muted">
      <Spinner size={20} />
      <span>{label}</span>
    </div>
  );
}

type FlashVariant = 'info' | 'success' | 'warning' | 'danger';
const flashStyles: Record<FlashVariant, { cls: string; icon: Icon }> = {
  info: { cls: 'border-info/40 bg-info-subtle', icon: InfoIcon },
  success: { cls: 'border-success/40 bg-success-subtle', icon: CheckCircleIcon },
  warning: { cls: 'border-warning/40 bg-warning-subtle', icon: AlertIcon },
  danger: { cls: 'border-danger/40 bg-danger-subtle', icon: StopIcon },
};
const flashIconColor: Record<FlashVariant, string> = {
  info: 'text-info',
  success: 'text-success',
  warning: 'text-warning',
  danger: 'text-danger',
};

export function Flash({
  variant = 'info',
  title,
  children,
  action,
  onDismiss,
  className,
}: {
  variant?: FlashVariant;
  title?: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  onDismiss?: () => void;
  className?: string;
}) {
  const { cls, icon: I } = flashStyles[variant];
  return (
    <div
      role={variant === 'danger' ? 'alert' : 'status'}
      className={clsx('flex items-start gap-3 rounded-md border px-4 py-3', cls, className)}
    >
      <I size={16} className={clsx('mt-0.5 shrink-0', flashIconColor[variant])} />
      <div className="min-w-0 flex-1">
        {title && <p className="font-semibold">{title}</p>}
        {children && <div className={clsx(title && 'mt-0.5', 'text-fg/90')}>{children}</div>}
      </div>
      {action}
      {onDismiss && (
        <button type="button" onClick={onDismiss} aria-label="Dismiss" className="text-muted hover:text-fg">
          <XIcon size={16} />
        </button>
      )}
    </div>
  );
}

/** Renders an API error with its request id (for support). */
export function ErrorState({
  error,
  title,
  className,
}: {
  error: unknown;
  title?: string;
  className?: string;
}) {
  const apiError = isApiError(error) ? error : null;
  const message = apiError?.message ?? (error instanceof Error ? error.message : 'Something went wrong.');
  return (
    <Flash
      variant="danger"
      className={className}
      title={title ?? (apiError?.status === 403 ? 'You do not have access' : 'Something went wrong')}
    >
      <p>{message}</p>
      {apiError?.details && apiError.details.length > 0 && (
        <ul className="mt-1 list-disc pl-5 text-sm">
          {apiError.details.map((d, i) => (
            <li key={i}>{d.field ? `${d.field}: ${d.message}` : d.message}</li>
          ))}
        </ul>
      )}
      {apiError?.requestId && (
        <p className="mt-1 text-xs text-muted">
          Request ID <code className="select-all">{apiError.requestId}</code>
        </p>
      )}
    </Flash>
  );
}

export function Blankslate({
  icon: I,
  title,
  children,
  action,
  className,
  compact,
}: {
  icon?: Icon;
  title: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  className?: string;
  compact?: boolean;
}) {
  return (
    <div
      className={clsx(
        'flex flex-col items-center text-center',
        compact ? 'px-6 py-8' : 'px-6 py-16',
        className,
      )}
    >
      {I && <I size={24} className="mb-3 text-muted" />}
      <h3 className="text-base font-semibold text-fg">{title}</h3>
      {children && <div className="mt-1 max-w-md text-muted">{children}</div>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function CopyButton({
  value,
  label = 'Copy',
  className,
}: {
  value: string;
  label?: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } catch {
          setCopied(false);
        }
      }}
      aria-label={copied ? 'Copied' : label}
      title={copied ? 'Copied!' : label}
      className={clsx(
        'inline-flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-subtle hover:text-fg',
        className,
      )}
    >
      {copied ? <CheckCircleIcon size={16} className="text-success" /> : <CopyIcon size={16} />}
    </button>
  );
}
