import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable } from '@nestjs/common';
import { signWebhookPayload, type EnvelopeCipher } from '@sep/crypto';
import {
  WebhookDeliveryStatus,
  WebhookStatus,
  isUniqueViolation,
  withDbContext,
  type Prisma,
} from '@sep/database';
import type { SafeHttpClient } from '@sep/integration-sdk';
import {
  QueueName,
  WebhookJobName,
  createJobEnvelope,
  type WebhookDispatchPayload,
} from '@sep/shared-types';
import type { Queue } from 'bullmq';
import { WORKER_CONFIG, type WorkerConfig } from '../../config/worker-config';
import { PrismaService } from '../../infrastructure/infrastructure.module';
import {
  CREDENTIAL_CIPHER,
  OUTBOUND_HTTP,
  classifyFailure,
  webhookSecretAad,
} from '../integrations/integration-runtime';

export class RetryableDeliveryError extends Error {}

export const WEBHOOK_USER_AGENT = 'SEP-Webhooks/1';

/**
 * Customer webhook fan-out and delivery (ADR-0015). Bodies carry ids and
 * status only; each request is signed (timestamp + body) so receivers can
 * verify origin and reject replays.
 */
@Injectable()
export class WebhookDeliverer {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CREDENTIAL_CIPHER) private readonly cipher: EnvelopeCipher,
    @Inject(OUTBOUND_HTTP) private readonly http: SafeHttpClient,
    @Inject(WORKER_CONFIG) private readonly config: WorkerConfig,
    @InjectQueue(QueueName.WEBHOOK) private readonly queue: Queue,
  ) {}

  async dispatch(
    tenantId: string,
    event: WebhookDispatchPayload,
    correlationId: string,
  ): Promise<number> {
    const body = {
      id: event.eventId,
      type: event.eventType,
      occurredAt: event.occurredAt,
      organizationId: event.organizationId,
      data: event.data,
    };
    const deliveries = await withDbContext(this.prisma, { tenantId }, async (tx) => {
      const subscriptions = await tx.webhookSubscription.findMany({
        where: {
          tenantId,
          organizationId: event.organizationId,
          status: WebhookStatus.ACTIVE,
          ...(event.subscriptionId
            ? { id: event.subscriptionId }
            : { events: { has: event.eventType } }),
        },
        select: { id: true },
      });
      const ids: string[] = [];
      for (const subscription of subscriptions) {
        try {
          const delivery = await tx.webhookDelivery.create({
            data: {
              tenantId,
              subscriptionId: subscription.id,
              eventId: event.eventId,
              eventType: event.eventType,
              payload: body as Prisma.InputJsonObject,
            },
          });
          ids.push(delivery.id);
        } catch (error) {
          if (!isUniqueViolation(error)) throw error; // already fanned out by an earlier attempt
        }
      }
      return ids;
    });
    for (const deliveryId of deliveries) {
      await this.queue.add(
        WebhookJobName.DELIVER,
        createJobEnvelope({ correlationId, tenantId, payload: { deliveryId } }),
        { jobId: `delivery-${deliveryId}` },
      );
    }
    return deliveries.length;
  }

  async deliver(
    tenantId: string,
    deliveryId: string,
    lastAttempt: boolean,
    now: () => number = Date.now,
  ): Promise<string> {
    const loaded = await withDbContext(this.prisma, { tenantId }, (tx) =>
      tx.webhookDelivery.findFirst({
        where: { tenantId, id: deliveryId },
        include: { subscription: true },
      }),
    );
    if (!loaded) return 'skipped:not_found';
    if (loaded.status !== WebhookDeliveryStatus.PENDING) return 'skipped:final';
    const subscription = loaded.subscription;
    if (subscription.status !== WebhookStatus.ACTIVE) {
      await this.record(tenantId, deliveryId, {
        status: WebhookDeliveryStatus.FAILED,
        errorCode: 'webhook.disabled',
      });
      return 'failed:disabled';
    }

    const secret = await this.cipher.decrypt(
      subscription.secretCiphertext,
      webhookSecretAad(tenantId, subscription.id),
    );
    const body = JSON.stringify(loaded.payload);
    const timestamp = Math.floor(now() / 1000);
    let status: number | null = null;
    let errorCode: string | null = null;
    try {
      const response = await this.http.request({
        method: 'POST',
        url: subscription.url,
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': WEBHOOK_USER_AGENT,
          'X-SEP-Event-Id': loaded.eventId,
          'X-SEP-Event-Type': loaded.eventType,
          'X-SEP-Delivery-Id': loaded.id,
          'X-SEP-Timestamp': String(timestamp),
          'X-SEP-Signature': signWebhookPayload(secret, timestamp, body),
        },
        body,
      });
      status = response.status;
      if (status < 200 || status >= 300) errorCode = `webhook.http_${status}`;
    } catch (error) {
      const failure = classifyFailure(error);
      if (!failure) throw error;
      errorCode = failure.code;
    }

    if (!errorCode) {
      await withDbContext(this.prisma, { tenantId }, async (tx) => {
        await tx.webhookDelivery.update({
          where: { tenantId_id: { tenantId, id: deliveryId } },
          data: {
            status: WebhookDeliveryStatus.SUCCEEDED,
            attempts: { increment: 1 },
            responseStatus: status,
            errorCode: null,
            lastAttemptAt: new Date(),
            deliveredAt: new Date(),
          },
        });
        await tx.webhookSubscription.updateMany({
          where: { tenantId, id: subscription.id, consecutiveFailures: { gt: 0 } },
          data: { consecutiveFailures: 0 },
        });
      });
      return 'delivered';
    }

    // Destinations blocked by the SSRF policy and 4xx answers (except 408/429) are not retried.
    const permanent =
      errorCode.startsWith('outbound.destination_blocked') ||
      errorCode === 'outbound.scheme_not_allowed' ||
      errorCode === 'outbound.url_invalid' ||
      (status !== null && status >= 400 && status < 500 && status !== 408 && status !== 429);
    const final = lastAttempt || permanent;
    await withDbContext(this.prisma, { tenantId }, async (tx) => {
      await tx.webhookDelivery.update({
        where: { tenantId_id: { tenantId, id: deliveryId } },
        data: {
          attempts: { increment: 1 },
          responseStatus: status,
          errorCode,
          lastAttemptAt: new Date(),
          ...(final ? { status: WebhookDeliveryStatus.FAILED } : {}),
        },
      });
      if (final) {
        const updated = await tx.webhookSubscription.update({
          where: { tenantId_id: { tenantId, id: subscription.id } },
          data: { consecutiveFailures: { increment: 1 } },
          select: { consecutiveFailures: true },
        });
        if (updated.consecutiveFailures >= this.config.WEBHOOK_DISABLE_AFTER_FAILURES) {
          await tx.webhookSubscription.updateMany({
            where: { tenantId, id: subscription.id, status: WebhookStatus.ACTIVE },
            data: { status: WebhookStatus.DISABLED, disabledReason: 'too_many_failures' },
          });
        }
      }
    });
    if (!final) throw new RetryableDeliveryError(errorCode);
    return `failed:${errorCode}`;
  }

  private record(tenantId: string, deliveryId: string, data: Prisma.WebhookDeliveryUpdateInput) {
    return withDbContext(this.prisma, { tenantId }, (tx) =>
      tx.webhookDelivery.update({ where: { tenantId_id: { tenantId, id: deliveryId } }, data }),
    );
  }
}
