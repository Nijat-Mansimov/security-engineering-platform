/** Building blocks of the cinematic marketing design (landing page and footer). */
import { clsx } from 'clsx';
import { gsap } from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import { Link } from 'react-router';
import './cinematic.css';

gsap.registerPlugin(ScrollTrigger);

export { gsap };

export const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Element follows the pointer a little and springs back (skipped for reduced motion / touch). */
export function useMagnetic<T extends HTMLElement>(ref: RefObject<T | null>) {
  useEffect(() => {
    const el = ref.current;
    if (!el || reducedMotion() || !window.matchMedia('(hover: hover)').matches) return;
    const move = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      const x = e.clientX - r.left - r.width / 2;
      const y = e.clientY - r.top - r.height / 2;
      gsap.to(el, {
        x: x * 0.35,
        y: y * 0.35,
        rotationX: -y * 0.12,
        rotationY: x * 0.12,
        scale: 1.04,
        ease: 'power2.out',
        duration: 0.4,
      });
    };
    const leave = () =>
      gsap.to(el, {
        x: 0,
        y: 0,
        rotationX: 0,
        rotationY: 0,
        scale: 1,
        ease: 'elastic.out(1, 0.3)',
        duration: 1.2,
      });
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerleave', leave);
    return () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerleave', leave);
      gsap.killTweensOf(el);
    };
  }, [ref]);
}

type PillProps = { className?: string; children: ReactNode; primary?: boolean } & (
  | { to: string; href?: never; onClick?: never }
  | { href: string; to?: never; onClick?: never }
  | { onClick: () => void; to?: never; href?: never; label?: string }
);

/** Glass pill: a router link (`to`), an in-page anchor (`href`) or a button, with the magnetic hover. */
export function MagneticPill(props: PillProps) {
  const linkRef = useRef<HTMLAnchorElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  useMagnetic(linkRef);
  useMagnetic(buttonRef);
  const className = clsx(
    'cine-glass inline-flex items-center justify-center rounded-full',
    props.primary && 'cine-glass-primary',
    props.className,
  );
  if (props.to !== undefined) {
    return (
      <Link ref={linkRef} to={props.to} className={className}>
        {props.children}
      </Link>
    );
  }
  if (props.href !== undefined) {
    return (
      <a ref={linkRef} href={props.href} className={className}>
        {props.children}
      </a>
    );
  }
  return (
    <button
      ref={buttonRef}
      type="button"
      onClick={props.onClick}
      aria-label={props.label}
      className={clsx(className, 'cursor-pointer')}
    >
      {props.children}
    </button>
  );
}

/** Breathing aurora glow + fading grid, absolutely positioned behind a section. */
export function CinematicBackdrop({ className }: { className?: string }) {
  return (
    <>
      <div
        aria-hidden
        className={clsx(
          'cine-aurora animate-cine-breathe pointer-events-none absolute left-1/2 top-1/2 z-0 h-[60vh] w-[80vw] -translate-x-1/2 -translate-y-1/2 rounded-[50%] blur-[80px]',
          className,
        )}
      />
      <div aria-hidden className="cine-grid pointer-events-none absolute inset-0 z-0" />
    </>
  );
}

export const MARQUEE_ITEMS = [
  'Detections as code',
  'Pull-request review',
  'MITRE ATT&CK coverage',
  'XQL · SPL · KQL conversion',
  'Approval-gated deployments',
  'SSO · SCIM · audit',
];

function MarqueeRun({ items }: { items: string[] }) {
  return (
    <div className="flex items-center gap-12 px-6">
      {items.map((text, i) => (
        <span key={text} className="flex items-center gap-12">
          <span>{text}</span>
          <span className={i % 2 ? 'text-accent' : 'text-brand-fg'}>✦</span>
        </span>
      ))}
    </div>
  );
}

/** Tilted, endlessly scrolling band of words (decorative). */
export function Marquee({
  items = MARQUEE_ITEMS,
  tilt = 'left',
  className,
}: {
  items?: string[];
  tilt?: 'left' | 'right';
  className?: string;
}) {
  return (
    <div
      aria-hidden
      className={clsx(
        'z-10 w-full scale-110 overflow-hidden border-y border-default/60 bg-canvas/60 py-4 shadow-2xl backdrop-blur-md',
        tilt === 'left' ? '-rotate-2' : 'rotate-2',
        className,
      )}
    >
      <div
        className={clsx(
          'flex w-max font-mono text-xs font-semibold uppercase tracking-[0.3em] text-muted md:text-sm',
          tilt === 'left' ? 'animate-cine-marquee' : 'animate-cine-marquee-reverse',
        )}
      >
        <MarqueeRun items={items} />
        <MarqueeRun items={items} />
      </div>
    </div>
  );
}

/** Small glass label above a section heading. */
export function Eyebrow({ children }: { children: ReactNode }) {
  return (
    <p className="cine-glass inline-flex items-center gap-2 rounded-full px-4 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.2em] text-muted">
      <span className="animate-cine-pulse inline-block h-1.5 w-1.5 rounded-full bg-brand" />
      {children}
    </p>
  );
}

/**
 * Fades up every `[data-reveal]` element inside `root` as it scrolls into view.
 * With reduced motion nothing is hidden or animated.
 */
export function useScrollReveal(root: RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!root.current || reducedMotion()) return;
    const ctx = gsap.context(() => {
      const items = gsap.utils.toArray<HTMLElement>('[data-reveal]');
      gsap.set(items, { y: 48, opacity: 0 });
      ScrollTrigger.batch(items, {
        start: 'top 90%',
        once: true,
        onEnter: (batch) =>
          gsap.to(batch, {
            y: 0,
            opacity: 1,
            stagger: 0.08,
            duration: 0.9,
            ease: 'power3.out',
            overwrite: true,
          }),
      });
    }, root);
    return () => ctx.revert();
  }, [root]);
}
