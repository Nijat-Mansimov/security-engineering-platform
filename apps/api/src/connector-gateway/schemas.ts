import { z } from 'zod';

const PEM_CSR =
  /^-----BEGIN CERTIFICATE REQUEST-----[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE REQUEST-----\s*$/;
const ERROR_CODE = z.string().regex(/^[a-z][a-z0-9_.]{0,99}$/);
const VERSION = z.string().regex(/^[0-9A-Za-z.+-]{1,32}$/);
const PLATFORM_WORD = z.string().regex(/^[a-z0-9_]{1,32}$/);

export const enrollSchema = z
  .object({
    token: z.string().regex(/^sep_cet_[A-Za-z0-9_-]{43}$/),
    csr: z.string().max(8192).regex(PEM_CSR),
    hostname: z.string().regex(/^[A-Za-z0-9._-]{1,255}$/),
    agentVersion: VERSION,
    os: PLATFORM_WORD,
    arch: PLATFORM_WORD,
  })
  .strict();

export const renewSchema = z.object({ csr: z.string().max(8192).regex(PEM_CSR) }).strict();

export const heartbeatSchema = z
  .object({
    agentVersion: VERSION,
    os: PLATFORM_WORD,
    arch: PLATFORM_WORD,
    integrations: z
      .array(
        z
          .object({
            integrationId: z.uuid(),
            healthy: z.boolean(),
            errorCode: ERROR_CODE.nullable().optional(),
          })
          .strict(),
      )
      .max(100)
      .default([]),
  })
  .strict();

export const leaseSchema = z.object({ max: z.number().int().min(1).max(10).default(1) }).strict();

/** Agent reports are untrusted input: strict shape, bounded sizes, no free-form vendor bodies. */
export const jobResultSchema = z
  .object({
    status: z.enum(['succeeded', 'failed']),
    errorCode: ERROR_CODE.nullable().optional(),
    retryable: z.boolean().optional(),
    externalId: z.string().max(255).nullable().optional(),
    outcome: z.enum(['created', 'updated', 'deleted', 'absent']).nullable().optional(),
    ruleStatus: z
      .object({
        exists: z.boolean(),
        enabled: z.boolean().nullable(),
        contentMatches: z.boolean().nullable(),
      })
      .strict()
      .nullable()
      .optional(),
    validation: z
      .object({ valid: z.boolean(), messages: z.array(z.string().max(500)).max(10) })
      .strict()
      .nullable()
      .optional(),
    health: z
      .object({ healthy: z.boolean(), errorCode: ERROR_CODE.nullable() })
      .strict()
      .nullable()
      .optional(),
  })
  .strict();

export type EnrollRequest = z.infer<typeof enrollSchema>;
export type HeartbeatRequest = z.infer<typeof heartbeatSchema>;
export type JobResult = z.infer<typeof jobResultSchema>;
