import { InstrumentedWorkerHost } from '../../infrastructure/job-telemetry';
import { InjectQueue, OnWorkerEvent, Processor } from '@nestjs/bullmq';
import { Logger, type OnModuleInit } from '@nestjs/common';
import { CommercialJobName, QueueName, createJobEnvelope } from '@sep/shared-types';
import { Job, Queue, UnrecoverableError } from 'bullmq';
import { CommercialMaintenance } from './commercial-maintenance';

const SCHEDULES: Array<{ id: string; name: CommercialJobName; everyMs: number }> = [
  {
    id: 'subscription-lifecycle',
    name: CommercialJobName.SUBSCRIPTION_LIFECYCLE,
    everyMs: 15 * 60_000,
  },
  { id: 'usage-flush', name: CommercialJobName.USAGE_FLUSH, everyMs: 5 * 60_000 },
  { id: 'storage-metering', name: CommercialJobName.STORAGE_METERING, everyMs: 60 * 60_000 },
  { id: 'audit-retention', name: CommercialJobName.AUDIT_RETENTION, everyMs: 24 * 60 * 60_000 },
];

@Processor(QueueName.COMMERCIAL, { concurrency: 1 })
export class CommercialProcessor extends InstrumentedWorkerHost implements OnModuleInit {
  private readonly logger = new Logger(CommercialProcessor.name);

  constructor(
    private readonly maintenance: CommercialMaintenance,
    @InjectQueue(QueueName.COMMERCIAL) private readonly queue: Queue,
  ) {
    super();
  }

  async onModuleInit(): Promise<void> {
    for (const schedule of SCHEDULES) {
      await this.queue.upsertJobScheduler(
        schedule.id,
        { every: schedule.everyMs },
        {
          name: schedule.name,
          data: createJobEnvelope({ correlationId: schedule.id, tenantId: null, payload: {} }),
          opts: { removeOnComplete: { count: 50 }, removeOnFail: { count: 50 }, attempts: 1 },
        },
      );
    }
  }

  async handle(job: Job): Promise<unknown> {
    switch (job.name) {
      case CommercialJobName.SUBSCRIPTION_LIFECYCLE:
        return this.maintenance.subscriptionLifecycle();
      case CommercialJobName.USAGE_FLUSH:
        return this.maintenance.flushApiUsage();
      case CommercialJobName.STORAGE_METERING:
        return this.maintenance.meterStorage();
      case CommercialJobName.AUDIT_RETENTION:
        return this.maintenance.auditRetention();
      default:
        throw new UnrecoverableError(`Unsupported job name on ${QueueName.COMMERCIAL} queue`);
    }
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error): void {
    this.logger.warn(
      { jobName: job?.name, reason: error.message },
      'Commercial maintenance job failed',
    );
  }
}
