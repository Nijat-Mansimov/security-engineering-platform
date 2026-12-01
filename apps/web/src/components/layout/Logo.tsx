import { clsx } from 'clsx';
import { Link } from 'react-router';

/* SEP brand (public/brand/*.svg): a rounded tile with a chamfered "S" and an amber
 * signal corner; the wordmark uses the same 45° cut corners. Colours follow the theme. */
const GLYPH =
  'M12.8,12.8 L42.8,12.8 L51.2,21.2 L51.2,23.6 L23.6,23.6 L23.6,28.4 L51.2,28.4 L51.2,51.2 L21.2,51.2 L12.8,42.8 L12.8,40.4 L40.4,40.4 L40.4,35.6 L12.8,35.6 Z';
const CORNER = 'M42.8,12.8 L51.2,12.8 L51.2,21.2 Z';
const WORDMARK =
  'M0,0 L36,0 L44,8 L44,18 L13,18 L13,26 L44,26 L44,64 L8,64 L0,56 L0,46 L31,46 L31,38 L0,38 Z M51,0 L87,0 L95,8 L95,18 L64,18 L64,26 L91,26 L91,38 L64,38 L64,46 L95,46 L95,64 L59,64 L51,56 Z M102,0 L138,0 L146,8 L146,38 L115,38 L115,64 L110,64 L102,56 Z M115,18 L133,18 L133,26 L115,26 Z';

/** The SEP tile mark. */
export function LogoMark({ size = 32, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden className={clsx('shrink-0', className)}>
      <rect width="64" height="64" rx="14" fill="var(--brand)" />
      <path d={GLYPH} fill="var(--fg-on-emphasis)" />
      <path d={CORNER} fill="var(--accent)" />
    </svg>
  );
}

/** The "SEP" wordmark in the current text colour; ``height`` in px (width follows). */
export function LogoWordmark({ height = 18, className }: { height?: number; className?: string }) {
  return (
    <svg
      height={height}
      width={(height * 146) / 64}
      viewBox="0 0 146 64"
      aria-hidden
      className={clsx('shrink-0', className)}
    >
      <path d={WORDMARK} fill="currentColor" fillRule="evenodd" />
    </svg>
  );
}

/** Mark + wordmark (the horizontal logo). */
export function LogoLockup({ size = 32, className }: { size?: number; className?: string }) {
  return (
    <span className={clsx('inline-flex items-center', className)} style={{ gap: size * 0.3 }}>
      <LogoMark size={size} />
      <LogoWordmark height={size * 0.68} />
    </span>
  );
}

export function Logo({
  to = '/',
  withText = true,
  className,
}: {
  to?: string;
  withText?: boolean;
  className?: string;
}) {
  return (
    <Link to={to} className={clsx('inline-flex items-center', className)} aria-label="SEP home">
      {withText ? <LogoLockup /> : <LogoMark />}
    </Link>
  );
}
