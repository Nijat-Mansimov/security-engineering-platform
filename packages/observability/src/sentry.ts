import * as Sentry from '@sentry/node';

let enabled = false;

/**
 * Opt-in error reporting (ADR-0020). Only unexpected errors are captured;
 * requests are reduced to method and route so no headers, cookies, bodies or
 * query strings reach the error tracker.
 */
export function initSentry(options: {
  dsn: string | undefined;
  service: string;
  environment: string;
  release: string;
}): boolean {
  if (!options.dsn) return false;
  Sentry.init({
    dsn: options.dsn,
    environment: options.environment,
    release: `${options.service}@${options.release}`,
    tracesSampleRate: 0,
    defaultIntegrations: false,
    beforeSend: (event) =>
      scrubEvent(event as unknown as ScrubbableEvent) as unknown as typeof event,
  });
  enabled = true;
  return true;
}

export interface ScrubbableEvent {
  request?: { method?: string; url?: string; [key: string]: unknown };
  user?: unknown;
  extra?: unknown;
  breadcrumbs?: unknown;
}

export function scrubEvent<T extends ScrubbableEvent>(event: T): T {
  if (event.request) {
    const { method, url } = event.request;
    event.request = { method, url: typeof url === 'string' ? url.split('?')[0] : undefined };
  }
  delete event.user;
  delete event.extra;
  delete event.breadcrumbs;
  return event;
}

export function captureError(error: unknown, tags: Record<string, string> = {}): void {
  if (!enabled) return;
  Sentry.withScope((scope) => {
    for (const [k, v] of Object.entries(tags)) scope.setTag(k, v);
    Sentry.captureException(error);
  });
}

export async function flushSentry(): Promise<void> {
  if (enabled) await Sentry.flush(2000).catch(() => false);
}
