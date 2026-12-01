import { randomUUID } from 'node:crypto';
import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import {
  QueueName,
  WebhookJobName,
  createJobEnvelope,
  type WebhookDispatchPayload,
  type WebhookEventType,
} from '@sep/shared-types';
import type { Queue } from 'bullmq';

export type WebhookEventData = WebhookDispatchPayload['data'];

/**
 * Producer side of customer webhooks: enqueues a dispatch job per event. Call
 * only after the transaction that caused the event has committed. Failing to
 * enqueue a notification never fails the operation that caused it.
 */
@Injectable()
export class WebhookEventsService {
  private readonly logger = new Logger(WebhookEventsService.name);

  constructor(@InjectQueue(QueueName.WEBHOOK) private readonly queue: Queue) {}

  async emit(input: {
    tenantId: string;
    organizationId: string;
    type: WebhookEventType;
    data: WebhookEventData;
    correlationId: string;
    subscriptionId?: string;
  }): Promise<string> {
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
            ...(input.subscriptionId ? { subscriptionId: input.subscriptionId } : {}),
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
    return eventId;
  }
}
