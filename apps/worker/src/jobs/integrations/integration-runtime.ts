import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { EnvelopeCipher, createKeyEncryptionKeyProvider } from '@sep/crypto';
import { withDbContext, type Integration, type IntegrationCredential } from '@sep/database';
import { createDefaultProviderRegistry } from '@sep/integrations';
import {
  AdapterError,
  AdapterErrorCode,
  OutboundBlockedError,
  OutboundRequestError,
  SafeHttpClient,
  parseHostList,
  type AdapterContext,
  type IntegrationAdapter,
  type ProviderRegistry,
} from '@sep/integration-sdk';
import {
  QueueName,
  WebhookJobName,
  createJobEnvelope,
  type WebhookDispatchPayload,
  type WebhookEventType,
} from '@sep/shared-types';
import type { Queue } from 'bullmq';
import { randomUUID } from 'node:crypto';
import { WORKER_CONFIG, type WorkerConfig } from '../../config/worker-config';
import { PrismaService } from '../../infrastructure/infrastructure.module';

export const PROVIDER_REGISTRY = Symbol('PROVIDER_REGISTRY');
export const CREDENTIAL_CIPHER = Symbol('CREDENTIAL_CIPHER');
export const OUTBOUND_HTTP = Symbol('OUTBOUND_HTTP');

export const integrationRuntimeProviders = [
  {
    provide: PROVIDER_REGISTRY,
    useFactory: (): ProviderRegistry => createDefaultProviderRegistry(),
  },
  {
    provide: CREDENTIAL_CIPHER,
    inject: [WORKER_CONFIG],
    useFactory: async (config: WorkerConfig) =>
      new EnvelopeCipher(await createKeyEncryptionKeyProvider(config)),
  },
  {
    provide: OUTBOUND_HTTP,
    inject: [WORKER_CONFIG],
    useFactory: (config: WorkerConfig) =>
      new SafeHttpClient({
        allowHttp: config.OUTBOUND_ALLOW_HTTP,
        allowedPrivateHosts: parseHostList(config.OUTBOUND_ALLOWED_PRIVATE_HOSTS),
        timeoutMs: config.OUTBOUND_TIMEOUT_MS,
      }),
  },
];

export function credentialAad(tenantId: string, integrationId: string, kind: string): string {
  return `integration_credentials:${tenantId}:${integrationId}:${kind}`;
}

export function webhookSecretAad(tenantId: string, subscriptionId: string): string {
  return `webhook_subscriptions:${tenantId}:${subscriptionId}`;
}

/** Normalised failure of an outbound integration call. */
export interface CallFailure {
  code: string;
  retryable: boolean;
}

export function classifyFailure(error: unknown): CallFailure | null {
  if (error instanceof AdapterError) return { code: error.code, retryable: error.retryable };
  if (error instanceof OutboundBlockedError) return { code: error.code, retryable: false };
  if (error instanceof OutboundRequestError)
    return { code: error.code, retryable: error.code !== 'outbound.response_too_large' };
  return null;
}

/**
 * Builds adapter contexts for DIRECT integrations. The credential is
 * decrypted only here, only for one call, and never logged.
 */
@Injectable()
export class IntegrationRuntime {
  constructor(
    @Inject(PROVIDER_REGISTRY) readonly registry: ProviderRegistry,
    @Inject(CREDENTIAL_CIPHER) private readonly cipher: EnvelopeCipher,
    @Inject(OUTBOUND_HTTP) private readonly http: SafeHttpClient,
  ) {}

  adapter(provider: string): IntegrationAdapter {
    const adapter = this.registry.get(provider);
    if (!adapter)
      throw new AdapterError(AdapterErrorCode.CONFIG_INVALID, `Unknown provider ${provider}`);
    return adapter;
  }

  async context(
    integration: Integration,
    credential: IntegrationCredential | null,
  ): Promise<AdapterContext> {
    const adapter = this.adapter(integration.provider);
    const config = adapter.descriptor.configSchema.safeParse(integration.config);
    if (!config.success)
      throw new AdapterError(
        AdapterErrorCode.CONFIG_INVALID,
        'Integration configuration is invalid',
      );
    let resolved = null;
    if (credential) {
      const secret = await this.cipher.decrypt(
        credential.ciphertext,
        credentialAad(integration.tenantId, integration.id, credential.kind),
      );
      resolved = { kind: credential.kind, secret };
    }
    return { config: config.data, credential: resolved, http: this.http };
  }
}

/** Worker-side producer of customer webhook events. Never fails the caller. */
@Injectable()
export class WebhookEmitter {
  private readonly logger = new Logger(WebhookEmitter.name);

  constructor(@InjectQueue(QueueName.WEBHOOK) private readonly queue: Queue) {}

  async emit(input: {
    tenantId: string;
    organizationId: string;
    type: WebhookEventType;
    data: WebhookDispatchPayload['data'];
    correlationId: string;
  }): Promise<void> {
    const eventId = randomUUID();
    try {
      await this.queue.add(
        WebhookJobName.DISPATCH,
        createJobEnvelope({
          correlationId: input.correlationId,
          tenantId: input.tenantId,
          payload: {
            organizationId: input.organizationId,
            eventId,
            eventType: input.type,
            occurredAt: new Date().toISOString(),
            data: input.data,
          },
        }),
        { jobId: `event-${eventId}` },
      );
    } catch (error) {
      this.logger.warn(
        { eventType: input.type, err: error instanceof Error ? error.message : 'unknown' },
        'webhook event could not be queued',
      );
    }
  }
}

/** Shared helper: append-only audit record written by the worker (no actor user). */
export async function workerAudit(
  prisma: PrismaService,
  tenantId: string,
  action: string,
  targetType: string,
  targetId: string,
  metadata: Record<string, string | number | boolean | null>,
  correlationId: string,
): Promise<void> {
  await withDbContext(prisma, { tenantId }, (tx) =>
    tx.auditLog.createMany({
      data: {
        tenantId,
        actorUserId: null,
        action,
        targetType,
        targetId,
        requestId: correlationId.slice(0, 128),
        metadata,
      },
    }),
  );
}
