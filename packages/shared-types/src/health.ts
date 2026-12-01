export type ComponentStatus = 'ok' | 'error';

export interface ComponentHealth {
  status: ComponentStatus;
  latencyMs: number;
}

export interface HealthReport {
  status: ComponentStatus;
  checks: Record<string, ComponentHealth>;
}

export type HealthProbe = () => Promise<unknown>;

class ProbeTimeoutError extends Error {
  constructor() {
    super('health probe timed out');
  }
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new ProbeTimeoutError()), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Runs all probes concurrently with a per-probe timeout. Failure details are
 * intentionally NOT included in the report: health endpoints are
 * unauthenticated and must not leak infrastructure information. Callers may
 * log failures via `onFailure`.
 */
export async function runHealthChecks(
  probes: Record<string, HealthProbe>,
  options: { timeoutMs?: number; onFailure?: (name: string, error: unknown) => void } = {},
): Promise<HealthReport> {
  const timeoutMs = options.timeoutMs ?? 2000;
  const entries = await Promise.all(
    Object.entries(probes).map(async ([name, probe]): Promise<[string, ComponentHealth]> => {
      const started = performance.now();
      try {
        await withTimeout(probe(), timeoutMs);
        return [name, { status: 'ok', latencyMs: Math.round(performance.now() - started) }];
      } catch (error) {
        options.onFailure?.(name, error);
        return [name, { status: 'error', latencyMs: Math.round(performance.now() - started) }];
      }
    }),
  );
  const checks = Object.fromEntries(entries);
  const status: ComponentStatus = entries.every(([, c]) => c.status === 'ok') ? 'ok' : 'error';
  return { status, checks };
}
