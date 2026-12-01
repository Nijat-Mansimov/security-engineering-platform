import { z } from 'zod';
import {
  commonEnvShape,
  databaseEnvShape,
  portNumber,
  redisEnvShape,
  requireTransportSecurity,
  requireInProduction,
} from '@sep/configuration';

const base64Pem = (label: string) =>
  z
    .string()
    .min(100)
    .transform((value, ctx) => {
      const pem = Buffer.from(value, 'base64').toString('utf8');
      if (!pem.includes(`-----BEGIN ${label}-----`)) {
        ctx.addIssue({ code: 'custom', message: `must be a base64-encoded PEM ${label}` });
        return z.NEVER;
      }
      return pem;
    });

/** Connector gateway configuration (ADR-0016). */
export const gatewayConfigSchema = z
  .object({
    ...commonEnvShape,
    ...databaseEnvShape,
    ...redisEnvShape,
    HOST: z.string().min(1).default('0.0.0.0'),
    CONNECTOR_GATEWAY_LISTEN_PORT: portNumber(8443),
    CONNECTOR_CA_CERT: base64Pem('CERTIFICATE'),
    CONNECTOR_CA_KEY: base64Pem('PRIVATE KEY'),
    /** Names (and IPs) the gateway's server certificate is issued for. */
    CONNECTOR_GATEWAY_HOSTNAMES: z
      .string()
      .default('connector-gateway,localhost')
      .transform((v) =>
        v
          .split(',')
          .map((h) => h.trim())
          .filter(Boolean),
      )
      .pipe(
        z
          .array(z.string().regex(/^[A-Za-z0-9.:-]{1,253}$/))
          .min(1)
          .max(20),
      ),
    CONNECTOR_CERT_TTL_HOURS: z.coerce
      .number()
      .int()
      .min(1)
      .max(24 * 30)
      .default(168),
    CONNECTOR_JOB_LEASE_SECONDS: z.coerce.number().int().min(30).max(3600).default(300),
    CONNECTOR_HEARTBEAT_SECONDS: z.coerce.number().int().min(5).max(300).default(30),
    /** Optional signed update manifest (JSON) and the artifact file it describes. */
    CONNECTOR_UPDATE_MANIFEST: z.string().max(8192).optional(),
    CONNECTOR_UPDATE_ARTIFACT_PATH: z.string().max(1024).optional(),
    METRICS_PORT: z.coerce.number().int().min(0).max(65535).default(0),
    BODY_LIMIT_BYTES: z.coerce
      .number()
      .int()
      .min(1024)
      .max(1024 * 1024)
      .default(256 * 1024),
  })
  .superRefine(requireInProduction(['REDIS_PASSWORD']))
  .superRefine(requireTransportSecurity);

export type GatewayConfig = z.output<typeof gatewayConfigSchema>;
export const GATEWAY_CONFIG = Symbol('GATEWAY_CONFIG');
