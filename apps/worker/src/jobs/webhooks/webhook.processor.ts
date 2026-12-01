import { InstrumentedWorkerHost } from '../../infrastructure/job-telemetry';
import { OnWorkerEvent, Processor } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import {
  QueueName,
  WebhookJobName,
  webhookDeliverJobSchema,
  webhookDispatchJobSchema,
} from '@sep/shared-types';
import { Job, UnrecoverableError } from 'bullmq';
import { WebhookDeliverer } from './webhook-deliverer';

@Processor(QueueName.WEBHOOK, { concurrency: 8 })
export class WebhookProcessor extends InstrumentedWorkerHost {
  private readonly logger = new Logger(WebhookProcessor.name);

  constructor(private readonly deliverer: WebhookDeliverer) {
    super();
  }

  async handle(job: Job): Promise<unknown> {
    if (job.name === WebhookJobName.DISPATCH) {
      const parsed = webhookDispatchJobSchema.safeParse(job.data);
      if (!parsed.success) throw new UnrecoverableError('Invalid webhook dispatch envelope');
      return this.deliverer.dispatch(
        parsed.data.tenantId,
        parsed.data.payload,
        parsed.data.correlationId,
      );
    }
    if (job.name === WebhookJobName.DELIVER) {
      const parsed = webhookDeliverJobSchema.safeParse(job.data);
      if (!parsed.success) throw new UnrecoverableError('Invalid webhook delivery envelope');
      const lastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      return this.deliverer.deliver(
        parsed.data.tenantId,
        parsed.data.payload.deliveryId,
        lastAttempt,
      );
    }
    throw new UnrecoverableError(`Unsupported job name on ${QueueName.WEBHOOK} queue`);
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error): void {
    // Never log URLs, payloads or secrets.
    this.logger.warn(
      {
        jobId: job?.id,
        jobName: job?.name,
        attemptsMade: job?.attemptsMade,
        reason: error.message,
      },
      'Webhook job failed',
    );
  }
}
