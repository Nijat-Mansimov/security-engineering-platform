import {
  ArrowRightIcon,
  ArrowUpIcon,
  RepoIcon,
  RocketIcon,
  ShieldCheckIcon,
  type Icon,
} from '@primer/octicons-react';
import { useEffect, useRef } from 'react';
import { CinematicBackdrop, gsap, MagneticPill, Marquee, reducedMotion } from './cinematic';

const LINKS: { label: string; to: string; icon?: Icon }[] = [
  { label: 'Security', to: '/security', icon: ShieldCheckIcon },
  { label: 'Pricing', to: '/pricing' },
  { label: 'Public rules', to: '/search/rules', icon: RepoIcon },
  { label: 'Sign in', to: '/dashboard' },
];

export interface CinematicFooterProps {
  /** Primary call to action: start a workspace, or open the dashboard when signed in. */
  primary: { label: string; onClick?: () => void; to?: string };
}

/**
 * Full-height "curtain reveal" footer: it is fixed behind the page and shown as
 * the content above scrolls away. Must be rendered inside a `.cinematic` page.
 */
export function CinematicFooter({ primary }: CinematicFooterProps) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const giantTextRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const linksRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!wrapperRef.current || reducedMotion()) return;
    const ctx = gsap.context(() => {
      gsap.fromTo(
        giantTextRef.current,
        { y: '10vh', scale: 0.8, opacity: 0 },
        {
          y: '0vh',
          scale: 1,
          opacity: 1,
          ease: 'power1.out',
          scrollTrigger: { trigger: wrapperRef.current, start: 'top 80%', end: 'bottom bottom', scrub: 1 },
        },
      );
      gsap.fromTo(
        [headingRef.current, linksRef.current],
        { y: 50, opacity: 0 },
        {
          y: 0,
          opacity: 1,
          stagger: 0.15,
          ease: 'power3.out',
          scrollTrigger: { trigger: wrapperRef.current, start: 'top 40%', end: 'bottom bottom', scrub: 1 },
        },
      );
    }, wrapperRef);
    return () => ctx.revert();
  }, []);

  const primaryContent = (
    <>
      <RocketIcon size={20} className="text-brand-fg" />
      {primary.label}
      <ArrowRightIcon size={16} className="text-muted transition-transform group-hover:translate-x-1" />
    </>
  );
  const primaryClass = 'group gap-3 px-8 py-4 text-sm font-semibold text-fg md:px-10 md:py-5 md:text-base';

  return (
    <div
      ref={wrapperRef}
      className="relative h-dvh min-h-[560px] w-full"
      style={{ clipPath: 'polygon(0% 0, 100% 0%, 100% 100%, 0 100%)' }}
    >
      <footer className="fixed bottom-0 left-0 flex h-dvh min-h-[560px] w-full flex-col justify-between overflow-hidden bg-canvas text-fg">
        <CinematicBackdrop />
        <div
          ref={giantTextRef}
          aria-hidden
          className="cine-giant pointer-events-none absolute -bottom-[5vh] left-1/2 z-0 -translate-x-1/2 select-none whitespace-nowrap"
        >
          SEP
        </div>

        <Marquee className="absolute left-0 top-24" />

        <div className="relative z-10 mx-auto mt-28 flex w-full max-w-5xl flex-1 flex-col items-center justify-center px-6">
          <h2
            ref={headingRef}
            className="cine-text-glow mb-10 text-center text-5xl font-black tracking-tighter md:mb-12 md:text-8xl"
          >
            Ready to ship detections?
          </h2>

          <div ref={linksRef} className="flex w-full flex-col items-center gap-6">
            <div className="flex w-full flex-wrap justify-center gap-4">
              {primary.to ? (
                <MagneticPill primary to={primary.to} className={primaryClass}>
                  {primaryContent}
                </MagneticPill>
              ) : (
                <MagneticPill primary onClick={primary.onClick ?? (() => undefined)} className={primaryClass}>
                  {primaryContent}
                </MagneticPill>
              )}
              <MagneticPill
                to="/pricing"
                className="px-8 py-4 text-sm font-semibold text-fg md:px-10 md:py-5 md:text-base"
              >
                Compare plans
              </MagneticPill>
            </div>

            <nav aria-label="Footer" className="mt-2 flex w-full flex-wrap justify-center gap-3 md:gap-5">
              {LINKS.map(({ label, to, icon: I }) => (
                <MagneticPill
                  key={label}
                  to={to}
                  className="gap-2 px-5 py-2.5 text-xs font-medium text-muted md:px-6 md:py-3 md:text-sm"
                >
                  {I && <I size={14} />}
                  {label}
                </MagneticPill>
              ))}
            </nav>
          </div>
        </div>

        <div className="relative z-20 flex w-full flex-col items-center justify-between gap-5 px-6 pb-8 md:flex-row md:px-12">
          <p className="order-2 font-mono text-[10px] font-semibold uppercase tracking-widest text-muted md:order-1 md:text-xs">
            © {new Date().getFullYear()} Security Engineering Platform
          </p>
          <p className="cine-glass order-1 flex items-center gap-2.5 rounded-full px-5 py-2.5 md:order-2">
            <span className="animate-cine-pulse inline-block h-2 w-2 rounded-full bg-brand" />
            <span className="font-mono text-[10px] font-semibold uppercase tracking-widest text-muted md:text-xs">
              Built for SOC &amp; detection-engineering teams
            </span>
          </p>
          <MagneticPill
            onClick={() => window.scrollTo({ top: 0, behavior: reducedMotion() ? 'auto' : 'smooth' })}
            label="Back to top"
            className="group order-3 h-12 w-12 text-muted"
          >
            <ArrowUpIcon size={18} className="transition-transform duration-300 group-hover:-translate-y-1" />
          </MagneticPill>
        </div>
      </footer>
    </div>
  );
}
