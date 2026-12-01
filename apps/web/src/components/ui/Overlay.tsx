import * as RDialog from '@radix-ui/react-dialog';
import * as RMenu from '@radix-ui/react-dropdown-menu';
import * as RTooltip from '@radix-ui/react-tooltip';
import { AlertIcon, CheckIcon, KeyIcon, TriangleDownIcon, XIcon, type Icon } from '@primer/octicons-react';
import { clsx } from 'clsx';
import { useId, useState, type ReactNode } from 'react';
import { Button } from './Button';
import { CopyButton, ErrorState, Flash } from './Feedback';
import { Input } from './Form';

/* ---------------------------------- Dialog --------------------------------- */

export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  size = 'md',
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  size?: 'sm' | 'md' | 'lg';
}) {
  const width = { sm: 'max-w-[440px]', md: 'max-w-[560px]', lg: 'max-w-[760px]' }[size];
  return (
    <RDialog.Root open={open} onOpenChange={onOpenChange}>
      <RDialog.Portal>
        <RDialog.Overlay className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[1px] data-[state=open]:animate-in" />
        <RDialog.Content
          className={clsx(
            'fixed left-1/2 top-[10vh] z-50 flex max-h-[80vh] w-[calc(100vw-32px)] -translate-x-1/2 flex-col rounded-xl border border-default bg-overlay shadow-overlay',
            width,
          )}
        >
          <div className="flex items-start gap-3 border-b border-default px-4 py-3">
            <div className="min-w-0 flex-1">
              <RDialog.Title className="text-base font-semibold">{title}</RDialog.Title>
              {description ? (
                <RDialog.Description className="mt-0.5 text-sm text-muted">{description}</RDialog.Description>
              ) : (
                <RDialog.Description className="sr-only">
                  {typeof title === 'string' ? title : 'Dialog'}
                </RDialog.Description>
              )}
            </div>
            <RDialog.Close
              aria-label="Close"
              className="rounded-md p-1 text-muted hover:bg-subtle hover:text-fg"
            >
              <XIcon size={16} />
            </RDialog.Close>
          </div>
          <div className="min-h-0 overflow-y-auto px-4 py-4">{children}</div>
          {footer && <div className="flex justify-end gap-2 border-t border-default px-4 py-3">{footer}</div>}
        </RDialog.Content>
      </RDialog.Portal>
    </RDialog.Root>
  );
}

/** Destructive or important confirmation. `confirmText` forces typing a name. */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  children,
  confirmLabel = 'Confirm',
  danger,
  confirmText,
  onConfirm,
  pending,
  error,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  children?: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  confirmText?: string;
  onConfirm: () => void;
  pending?: boolean;
  error?: unknown;
}) {
  const [typed, setTyped] = useState('');
  const confirmId = useId();
  const blocked = confirmText !== undefined && typed !== confirmText;
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) setTyped('');
        onOpenChange(o);
      }}
      title={title}
      size="sm"
      footer={
        <>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            variant={danger ? 'danger' : 'primary'}
            disabled={blocked}
            loading={pending}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {danger && (
          <Flash variant="warning">
            <span className="inline-flex items-center gap-1">
              <AlertIcon size={14} /> This action cannot be undone.
            </span>
          </Flash>
        )}
        {children}
        {confirmText !== undefined && (
          <div className="space-y-1.5">
            <label className="block text-sm" htmlFor={confirmId}>
              To confirm, type <strong className="font-mono">{confirmText}</strong>
            </label>
            <Input
              id={confirmId}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              autoComplete="off"
            />
          </div>
        )}
        {error ? <ErrorState error={error} /> : null}
      </div>
    </Dialog>
  );
}

/** Shows a one-time secret (API key, token, webhook secret) exactly once. */
export function SecretDialog({
  open,
  onClose,
  title,
  secret,
  description,
  extra,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  secret: string | null | undefined;
  description?: ReactNode;
  extra?: ReactNode;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={title}
      footer={
        <Button variant="primary" onClick={onClose}>
          I have copied it
        </Button>
      }
    >
      <div className="space-y-4">
        <Flash variant="warning" title="Copy it now">
          {description ?? 'For your security it will not be shown again. Store it in a secret manager.'}
        </Flash>
        <div className="flex items-center gap-2 rounded-md border border-default bg-inset px-3 py-2">
          <KeyIcon size={16} className="shrink-0 text-muted" />
          <code
            className="min-w-0 flex-1 select-all break-all font-mono text-[13px]"
            data-testid="one-time-secret"
          >
            {secret}
          </code>
          {secret && <CopyButton value={secret} label="Copy secret" />}
        </div>
        {extra}
      </div>
    </Dialog>
  );
}

/* ----------------------------------- Menu ---------------------------------- */

export const Menu = RMenu.Root;
export const MenuTrigger = RMenu.Trigger;

export function MenuContent({
  children,
  align = 'end',
  className,
}: {
  children: ReactNode;
  align?: 'start' | 'end' | 'center';
  className?: string;
}) {
  return (
    <RMenu.Portal>
      <RMenu.Content
        align={align}
        sideOffset={6}
        className={clsx(
          'z-50 min-w-[200px] rounded-xl border border-default bg-overlay p-1.5 shadow-overlay',
          className,
        )}
      >
        {children}
      </RMenu.Content>
    </RMenu.Portal>
  );
}

export function MenuItem({
  icon: I,
  children,
  onSelect,
  danger,
  description,
}: {
  icon?: Icon;
  children: ReactNode;
  onSelect?: () => void;
  danger?: boolean;
  description?: ReactNode;
}) {
  return (
    <RMenu.Item
      onSelect={onSelect}
      className={clsx(
        'flex cursor-pointer select-none items-start gap-2 rounded-md px-2 py-1.5 text-sm outline-none data-[highlighted]:bg-subtle',
        danger ? 'text-danger' : 'text-fg',
      )}
    >
      {I && <I size={16} className={clsx('mt-0.5 shrink-0', danger ? 'text-danger' : 'text-muted')} />}
      <span className="min-w-0">
        {children}
        {description && <span className="block text-xs text-muted">{description}</span>}
      </span>
    </RMenu.Item>
  );
}

export function MenuLabel({ children }: { children: ReactNode }) {
  return <RMenu.Label className="px-2 pb-1 pt-1.5 text-xs font-semibold text-muted">{children}</RMenu.Label>;
}

export const MenuSeparator = () => <RMenu.Separator className="my-1 h-px bg-default" />;

/* --------------------------------- Tooltip --------------------------------- */

export function Tooltip({ content, children }: { content: ReactNode; children: ReactNode }) {
  return (
    <RTooltip.Provider delayDuration={300}>
      <RTooltip.Root>
        <RTooltip.Trigger asChild>{children}</RTooltip.Trigger>
        <RTooltip.Portal>
          <RTooltip.Content
            sideOffset={6}
            className="z-50 rounded-md bg-emphasis px-2 py-1 text-xs text-canvas shadow-overlay"
          >
            {content}
          </RTooltip.Content>
        </RTooltip.Portal>
      </RTooltip.Root>
    </RTooltip.Provider>
  );
}

/* -------------------------------- Filter menu ------------------------------ */

export interface FilterOption {
  value: string;
  label: string;
}

/**
 * Compact filter button ("Severity ▾" / "Severity: High") with a single-choice
 * menu; the empty value means "any".
 */
export function FilterMenu({
  label,
  value,
  options,
  onChange,
  anyLabel = 'Any',
}: {
  label: string;
  value: string;
  options: FilterOption[];
  onChange: (value: string) => void;
  anyLabel?: string;
}) {
  const current = options.find((o) => o.value === value);
  return (
    <RMenu.Root>
      <RMenu.Trigger asChild>
        <button
          type="button"
          aria-label={`${label}: ${current?.label ?? anyLabel}`}
          className={clsx(
            'inline-flex h-8 max-w-[260px] items-center gap-1.5 rounded-md border px-3 text-sm shadow-sm transition-colors',
            current
              ? 'border-brand/50 bg-brand-subtle text-fg'
              : 'border-default bg-surface text-fg hover:bg-subtle',
          )}
        >
          <span className="text-muted">{label}</span>
          {current && <span className="truncate font-semibold">{current.label}</span>}
          <TriangleDownIcon size={16} className="shrink-0 text-muted" />
        </button>
      </RMenu.Trigger>
      <RMenu.Portal>
        <RMenu.Content
          align="start"
          sideOffset={6}
          className="z-50 max-h-[min(360px,var(--radix-dropdown-menu-content-available-height))] min-w-[220px] overflow-y-auto rounded-xl border border-default bg-overlay p-1.5 shadow-overlay"
        >
          <RMenu.Label className="px-2 pb-1 pt-0.5 text-xs font-semibold text-muted">
            Filter by {label.toLowerCase()}
          </RMenu.Label>
          <RMenu.RadioGroup value={value} onValueChange={onChange}>
            {[{ value: '', label: anyLabel }, ...options].map((o) => (
              <RMenu.RadioItem
                key={o.value || '__any'}
                value={o.value}
                className="flex cursor-pointer select-none items-center gap-2 rounded-md px-2 py-1.5 text-sm outline-none data-[highlighted]:bg-subtle"
              >
                <span className="flex w-4 justify-center">
                  <RMenu.ItemIndicator>
                    <CheckIcon size={16} className="text-brand-fg" />
                  </RMenu.ItemIndicator>
                </span>
                {o.label}
              </RMenu.RadioItem>
            ))}
          </RMenu.RadioGroup>
        </RMenu.Content>
      </RMenu.Portal>
    </RMenu.Root>
  );
}
