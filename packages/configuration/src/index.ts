import { readFileSync } from 'node:fs';
import { z } from 'zod';

/**
 * Thrown when environment configuration is invalid. The message lists the
 * offending variable names and the rule they violate — never their values,
 * because configuration routinely contains secrets.
 */
export class ConfigValidationError extends Error {
  constructor(public readonly issues: readonly string[]) {
    super(`Invalid configuration:\n  - ${issues.join('\n  - ')}`);
    this.name = 'ConfigValidationError';
  }
}

/** Strict boolean parsing: only "true"/"false"/"1"/"0" are accepted. */
export const booleanFromString = (defaultValue: boolean) =>
  z
    .enum(['true', 'false', '1', '0'])
    .default(defaultValue ? 'true' : 'false')
    .transform((value) => value === 'true' || value === '1');

export const portNumber = (defaultValue: number) =>
  z.coerce.number().int().min(1).max(65535).default(defaultValue);

export const nodeEnvSchema = z.enum(['development', 'test', 'production']).default('development');
export type NodeEnv = z.infer<typeof nodeEnvSchema>;

export const logLevelSchema = z
  .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
  .default('info');
export type LogLevel = z.infer<typeof logLevelSchema>;

export const commonEnvShape = {
  NODE_ENV: nodeEnvSchema,
  LOG_LEVEL: logLevelSchema,
};

export const databaseEnvShape = {
  DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\/.+/, 'must be a postgresql:// connection URL'),
  /** Connections per process (0 = Prisma default: 2 × CPUs + 1). */
  DATABASE_POOL_SIZE: z.coerce.number().int().min(0).max(200).default(0),
};

/** DATABASE_URL with the configured pool size (an explicit connection_limit in the URL wins). */
export function databaseUrlWithPool(config: {
  DATABASE_URL: string;
  DATABASE_POOL_SIZE: number;
}): string {
  if (!config.DATABASE_POOL_SIZE || /[?&]connection_limit=/.test(config.DATABASE_URL))
    return config.DATABASE_URL;
  const separator = config.DATABASE_URL.includes('?') ? '&' : '?';
  return `${config.DATABASE_URL}${separator}connection_limit=${config.DATABASE_POOL_SIZE}`;
}

export const redisEnvShape = {
  REDIS_HOST: z.string().min(1),
  REDIS_PORT: portNumber(6379),
  REDIS_PASSWORD: z.string().min(1).optional(),
  REDIS_DB: z.coerce.number().int().min(0).max(15).default(0),
  REDIS_TLS: booleanFromString(false),
  /** PEM CA bundle for a private Redis CA (with REDIS_TLS=true). */
  REDIS_TLS_CA_FILE: z.string().min(1).optional(),
  /**
   * Production refuses plaintext PostgreSQL/Redis connections unless this is
   * set explicitly (e.g. a single-host deployment on an isolated Docker
   * network). See docs/runbooks/production-readiness.md.
   */
  ALLOW_INSECURE_INTERNAL_TRANSPORT: booleanFromString(false),
};

/** Key-encryption keys for credential envelopes (ADR-0015, ADR-0021). */
export const credentialKeyEnvShape = {
  KEK_PROVIDER: z.enum(['local', 'aws-kms']).default('local'),
  /** Local KEKs "<id>:<64 hex>[,…]" (first is primary); with aws-kms only for legacy envelopes. */
  CREDENTIALS_KEKS: z
    .string()
    .regex(
      /^[A-Za-z0-9_-]{1,32}:[0-9a-fA-F]{64}(,[A-Za-z0-9_-]{1,32}:[0-9a-fA-F]{64})*$/,
      'must be "<id>:<64 hex>[,<id>:<64 hex>…]"',
    )
    .optional(),
  /** "<id>=<KMS key ARN or alias>[,…]" (first is primary). AWS credentials come from the role. */
  AWS_KMS_KEYS: z.string().max(4000).optional(),
  AWS_REGION: z
    .string()
    .regex(/^[a-z]{2}(-[a-z]+)+-\d$/)
    .optional(),
};

export function requireCredentialKeys(
  config: {
    KEK_PROVIDER: 'local' | 'aws-kms';
    CREDENTIALS_KEKS?: string | undefined;
    AWS_KMS_KEYS?: string | undefined;
  },
  ctx: z.RefinementCtx,
): void {
  if (config.KEK_PROVIDER === 'local' && !config.CREDENTIALS_KEKS) {
    ctx.addIssue({
      code: 'custom',
      path: ['CREDENTIALS_KEKS'],
      message: 'is required with KEK_PROVIDER=local',
    });
  }
  if (config.KEK_PROVIDER === 'aws-kms' && !config.AWS_KMS_KEYS) {
    ctx.addIssue({
      code: 'custom',
      path: ['AWS_KMS_KEYS'],
      message: 'is required with KEK_PROVIDER=aws-kms',
    });
  }
}

/** sslmode values that encrypt the PostgreSQL connection (libpq and Prisma). */
const ENCRYPTING_SSLMODES = ['require', 'verify-ca', 'verify-full'];

/**
 * In production, PostgreSQL and Redis connections must be encrypted
 * (G-SEC transport hardening, Phase 7). Use with `.superRefine(requireTransportSecurity)`.
 */
export function requireTransportSecurity(
  config: {
    NODE_ENV: NodeEnv;
    DATABASE_URL: string;
    REDIS_TLS: boolean;
    ALLOW_INSECURE_INTERNAL_TRANSPORT: boolean;
  },
  ctx: z.RefinementCtx,
): void {
  if (config.NODE_ENV !== 'production' || config.ALLOW_INSECURE_INTERNAL_TRANSPORT) return;
  const sslmode = /[?&]sslmode=([^&]+)/.exec(config.DATABASE_URL)?.[1];
  if (!sslmode || !ENCRYPTING_SSLMODES.includes(sslmode)) {
    ctx.addIssue({
      code: 'custom',
      path: ['DATABASE_URL'],
      message: 'must use sslmode=require (or verify-ca/verify-full) in production',
    });
  }
  if (!config.REDIS_TLS) {
    ctx.addIssue({ code: 'custom', path: ['REDIS_TLS'], message: 'must be true in production' });
  }
}

/**
 * Adds an issue for every listed key that is missing when NODE_ENV=production.
 * Use with `.superRefine(requireInProduction([...]))`.
 */
export function requireInProduction<K extends string>(keys: readonly K[]) {
  return (config: { NODE_ENV: NodeEnv } & Partial<Record<K, unknown>>, ctx: z.RefinementCtx) => {
    if (config.NODE_ENV !== 'production') return;
    for (const key of keys) {
      if (config[key] === undefined) {
        ctx.addIssue({ code: 'custom', path: [key], message: 'is required in production' });
      }
    }
  };
}

/**
 * Parses and freezes configuration. Empty strings are treated as "unset" so
 * that `${VAR:-}` interpolation in Docker Compose behaves like an absent var.
 */
export function parseEnv<S extends z.ZodType>(
  schema: S,
  env: Record<string, string | undefined> = process.env,
): Readonly<z.output<S>> {
  const cleaned = Object.fromEntries(
    Object.entries(env).filter(([, value]) => value !== undefined && value !== ''),
  );
  const result = schema.safeParse(cleaned);
  if (!result.success) {
    throw new ConfigValidationError(
      result.error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`),
    );
  }
  return Object.freeze(result.data) as Readonly<z.output<S>>;
}

export interface RedisConnectionOptions {
  host: string;
  port: number;
  password?: string;
  db: number;
  tls?: { ca?: string };
}

export function toRedisConnection(config: {
  REDIS_HOST: string;
  REDIS_PORT: number;
  REDIS_PASSWORD?: string | undefined;
  REDIS_DB: number;
  REDIS_TLS: boolean;
  REDIS_TLS_CA_FILE?: string | undefined;
}): RedisConnectionOptions {
  return {
    host: config.REDIS_HOST,
    port: config.REDIS_PORT,
    db: config.REDIS_DB,
    ...(config.REDIS_PASSWORD ? { password: config.REDIS_PASSWORD } : {}),
    ...(config.REDIS_TLS
      ? {
          tls: config.REDIS_TLS_CA_FILE
            ? { ca: readFileSync(config.REDIS_TLS_CA_FILE, 'utf8') }
            : {},
        }
      : {}),
  };
}
