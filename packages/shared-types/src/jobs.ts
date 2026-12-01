import { z } from 'zod';

export const JOB_ENVELOPE_VERSION = 1 as const;

/**
 * Every background job carries an explicit envelope. `tenantId` is mandatory
 * (nullable only for platform-level system jobs) so that, from Phase 1 on,
 * workers can establish the same tenant context the originating request had.
 */
export function jobEnvelopeSchema<P extends z.ZodType>(payload: P) {
  return z
    .object({
      version: z.literal(JOB_ENVELOPE_VERSION),
      correlationId: z.string().min(1).max(128),
      tenantId: z.uuid().nullable(),
      requestedAt: z.iso.datetime(),
      /** W3C trace context of the request that enqueued the job (ADR-0020). */
      traceparent: z
        .string()
        .regex(/^[0-9a-f]{2}-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/)
        .optional(),
      payload,
    })
    .strict();
}

export interface JobEnvelope<P> {
  version: typeof JOB_ENVELOPE_VERSION;
  correlationId: string;
  tenantId: string | null;
  requestedAt: string;
  traceparent?: string;
  payload: P;
}

/** Supplies the active trace context to new job envelopes (registered by @sep/observability users). */
let traceparentProvider: (() => string | undefined) | null = null;
export function setTraceparentProvider(provider: (() => string | undefined) | null): void {
  traceparentProvider = provider;
}

export function createJobEnvelope<P>(
  input: { correlationId: string; tenantId: string | null; payload: P },
  now: Date = new Date(),
): JobEnvelope<P> {
  return {
    version: JOB_ENVELOPE_VERSION,
    correlationId: input.correlationId,
    tenantId: input.tenantId,
    requestedAt: now.toISOString(),
    ...(traceparentProvider?.() ? { traceparent: traceparentProvider()! } : {}),
    payload: input.payload,
  };
}

export const systemPingPayloadSchema = z
  .object({
    note: z.string().max(200).optional(),
  })
  .strict();
export type SystemPingPayload = z.infer<typeof systemPingPayloadSchema>;

export const systemPingJobSchema = jobEnvelopeSchema(systemPingPayloadSchema);
export type SystemPingJob = z.infer<typeof systemPingJobSchema>;

export interface SystemPingResult {
  systemCheckId: string;
  processedAt: string;
}

/** Tenant-scoped jobs must carry a tenant id (never null). */
export function tenantJobEnvelopeSchema<P extends z.ZodType>(payload: P) {
  return jobEnvelopeSchema(payload).extend({ tenantId: z.uuid() });
}

export const gitSyncAccessPayloadSchema = z
  .object({
    /** Omit to reconcile every repository of the tenant. */
    repositoryId: z.uuid().optional(),
    reason: z.string().max(64),
  })
  .strict();
export const gitSyncAccessJobSchema = tenantJobEnvelopeSchema(gitSyncAccessPayloadSchema);
export type GitSyncAccessJob = z.infer<typeof gitSyncAccessJobSchema>;

export const gitPushReceivedPayloadSchema = z
  .object({
    repositoryId: z.uuid(),
    ref: z.string().max(255),
    before: z.string().regex(/^[0-9a-f]{40,64}$/),
    after: z.string().regex(/^[0-9a-f]{40,64}$/),
    pusherUserId: z.uuid().nullable(),
    commitCount: z.number().int().min(0),
  })
  .strict();
export const gitPushReceivedJobSchema = tenantJobEnvelopeSchema(gitPushReceivedPayloadSchema);
export type GitPushReceivedJob = z.infer<typeof gitPushReceivedJobSchema>;

export const gitRenameOrganizationPayloadSchema = z
  .object({
    organizationId: z.uuid(),
    newSlug: z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/),
  })
  .strict();
export const gitRenameOrganizationJobSchema = tenantJobEnvelopeSchema(
  gitRenameOrganizationPayloadSchema,
);
export type GitRenameOrganizationJob = z.infer<typeof gitRenameOrganizationJobSchema>;

export const detectionRepositoryPayloadSchema = z
  .object({ repositoryId: z.uuid(), reason: z.string().max(64) })
  .strict();
export const detectionRepositoryJobSchema = tenantJobEnvelopeSchema(
  detectionRepositoryPayloadSchema,
);
export type DetectionRepositoryJob = z.infer<typeof detectionRepositoryJobSchema>;

export const conversionRunPayloadSchema = z.object({ conversionId: z.uuid() }).strict();
export const conversionRunJobSchema = tenantJobEnvelopeSchema(conversionRunPayloadSchema);
export type ConversionRunJob = z.infer<typeof conversionRunJobSchema>;

export const deploymentJobPayloadSchema = z.object({ deploymentId: z.uuid() }).strict();
export const deploymentJobSchema = tenantJobEnvelopeSchema(deploymentJobPayloadSchema);
export type DeploymentJob = z.infer<typeof deploymentJobSchema>;

export const deploymentFinalizePayloadSchema = z
  .object({
    deploymentId: z.uuid(),
    /** Present when a connector agent reported the execution result. */
    connectorJobId: z.uuid().optional(),
  })
  .strict();
export const deploymentFinalizeJobSchema = tenantJobEnvelopeSchema(deploymentFinalizePayloadSchema);
export type DeploymentFinalizeJob = z.infer<typeof deploymentFinalizeJobSchema>;

/** Customer-visible webhook event types (ADR-0015). Payloads never carry query text or secrets. */
export const WebhookEventType = {
  DEPLOYMENT_REQUESTED: 'deployment.requested',
  DEPLOYMENT_APPROVED: 'deployment.approved',
  DEPLOYMENT_REJECTED: 'deployment.rejected',
  DEPLOYMENT_SUCCEEDED: 'deployment.succeeded',
  DEPLOYMENT_FAILED: 'deployment.failed',
  CONNECTOR_ONLINE: 'connector.online',
  CONNECTOR_OFFLINE: 'connector.offline',
  CONVERSION_COMPLETED: 'conversion.completed',
  WEBHOOK_PING: 'webhook.ping',
} as const;
export type WebhookEventType = (typeof WebhookEventType)[keyof typeof WebhookEventType];
export const WEBHOOK_EVENT_TYPES = Object.values(WebhookEventType) as [
  WebhookEventType,
  ...WebhookEventType[],
];

export const webhookDispatchPayloadSchema = z
  .object({
    organizationId: z.uuid(),
    eventId: z.uuid(),
    eventType: z.enum(WEBHOOK_EVENT_TYPES),
    occurredAt: z.iso.datetime(),
    /** Only this subscription (webhook.ping). */
    subscriptionId: z.uuid().optional(),
    data: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
  })
  .strict();
export const webhookDispatchJobSchema = tenantJobEnvelopeSchema(webhookDispatchPayloadSchema);
export type WebhookDispatchJob = z.infer<typeof webhookDispatchJobSchema>;
export type WebhookDispatchPayload = z.infer<typeof webhookDispatchPayloadSchema>;

export const webhookDeliverPayloadSchema = z.object({ deliveryId: z.uuid() }).strict();
export const webhookDeliverJobSchema = tenantJobEnvelopeSchema(webhookDeliverPayloadSchema);
export type WebhookDeliverJob = z.infer<typeof webhookDeliverJobSchema>;

export const connectorMonitorJobSchema = jobEnvelopeSchema(z.object({}).strict());
export type ConnectorMonitorJob = z.infer<typeof connectorMonitorJobSchema>;

export const integrationHealthPayloadSchema = z.object({ integrationId: z.uuid() }).strict();
export const integrationHealthJobSchema = tenantJobEnvelopeSchema(integrationHealthPayloadSchema);
export type IntegrationHealthJob = z.infer<typeof integrationHealthJobSchema>;
