import { DynamicModule, Global, Module } from '@nestjs/common';
import { z } from 'zod';
import {
  booleanFromString,
  commonEnvShape,
  databaseEnvShape,
  portNumber,
  redisEnvShape,
  credentialKeyEnvShape,
  requireCredentialKeys,
  requireTransportSecurity,
  requireInProduction,
} from '@sep/configuration';

export const workerConfigSchema = z
  .object({
    ...commonEnvShape,
    ...databaseEnvShape,
    ...redisEnvShape,
    HEALTH_HOST: z.string().min(1).default('0.0.0.0'),
    HEALTH_PORT: portNumber(3001),
    WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(100).default(5),
    FORGEJO_URL: z.url({ protocol: /^https?$/ }),
    FORGEJO_ADMIN_USERNAME: z.string().min(1).max(40).default('sep-platform'),
    FORGEJO_ADMIN_TOKEN: z.string().min(20).optional(),
    FORGEJO_ADMIN_PASSWORD: z.string().min(16).optional(),
    SECRETS_ENCRYPTION_KEY: z.string().regex(/^[0-9a-f]{64}$/i, 'must be 64 hex characters'),
    OPENSEARCH_URL: z.url({ protocol: /^https?$/ }),
    OPENSEARCH_USERNAME: z.string().min(1),
    OPENSEARCH_PASSWORD: z.string().min(8),
    /** Upper bound of rule files indexed per repository and run. */
    DETECTION_MAX_FILES: z.coerce.number().int().min(1).max(50_000).default(5000),
    // --- Query converter (ADR-0014) ---
    CONVERTER_URL: z.url({ protocol: /^https?$/ }).default('http://converter:8000'),
    CONVERTER_SERVICE_SECRET: z.string().min(32, 'must be at least 32 characters'),
    /** Conversions may include an AI fallback call, so the budget is larger than the API's. */
    CONVERTER_TIMEOUT_MS: z.coerce.number().int().min(1000).max(600_000).default(120_000),
    // --- Integrations, connectors, webhooks (ADR-0015, ADR-0016) ---
    ...credentialKeyEnvShape,
    OUTBOUND_ALLOW_HTTP: booleanFromString(false),
    OUTBOUND_ALLOWED_PRIVATE_HOSTS: z.string().max(2000).default(''),
    OUTBOUND_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120_000).default(20_000),
    CONNECTOR_OFFLINE_AFTER_SECONDS: z.coerce.number().int().min(30).max(3600).default(90),
    CONNECTOR_MONITOR_INTERVAL_SECONDS: z.coerce.number().int().min(5).max(600).default(30),
    /** Internal Prometheus listener (0 = off, ADR-0020). */
    METRICS_PORT: z.coerce.number().int().min(0).max(65535).default(0),
    WEBHOOK_DISABLE_AFTER_FAILURES: z.coerce.number().int().min(1).max(1000).default(50),
  })
  .superRefine(requireInProduction(['REDIS_PASSWORD']))
  .superRefine(requireTransportSecurity)
  .superRefine(requireCredentialKeys)
  .superRefine((config, ctx) => {
    if (config.NODE_ENV !== 'production') return;
    if (config.OUTBOUND_ALLOW_HTTP) {
      ctx.addIssue({
        code: 'custom',
        path: ['OUTBOUND_ALLOW_HTTP'],
        message: 'must be false in production',
      });
    }
    if (config.OUTBOUND_ALLOWED_PRIVATE_HOSTS.trim()) {
      ctx.addIssue({
        code: 'custom',
        path: ['OUTBOUND_ALLOWED_PRIVATE_HOSTS'],
        message: 'must be empty in production',
      });
    }
  })
  .superRefine((config, ctx) => {
    if (!config.FORGEJO_ADMIN_TOKEN && !config.FORGEJO_ADMIN_PASSWORD) {
      ctx.addIssue({
        code: 'custom',
        path: ['FORGEJO_ADMIN_TOKEN'],
        message: 'FORGEJO_ADMIN_TOKEN or FORGEJO_ADMIN_PASSWORD is required',
      });
    }
  });

export type WorkerConfig = z.output<typeof workerConfigSchema>;

export const WORKER_CONFIG = Symbol('WORKER_CONFIG');

@Global()
@Module({})
export class WorkerConfigModule {
  static forRoot(config: WorkerConfig): DynamicModule {
    return {
      module: WorkerConfigModule,
      providers: [{ provide: WORKER_CONFIG, useValue: config }],
      exports: [WORKER_CONFIG],
    };
  }
}
