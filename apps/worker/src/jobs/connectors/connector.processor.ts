import { InstrumentedWorkerHost } from '../../infrastructure/job-telemetry';
import { InjectQueue, OnWorkerEvent, Processor } from '@nestjs/bullmq';
import { Inject, Logger, type OnModuleInit } from '@nestjs/common';
import {
  ConnectorMaintenanceJobName,
  QueueName,
  createJobEnvelope,
  integrationHealthJobSchema,
} from '@sep/shared-types';
import { Job, Queue, UnrecoverableError } from 'bullmq';
import { WORKER_CONFIG, type WorkerConfig } from '../../config/worker-config';
import { ConnectorMonitor } from './connector-monitor';

const MONITOR_SCHEDULER_ID = 'connector-monitor';

@Processor(QueueName.CONNECTOR, { concurrency: 2 })
export class ConnectorProcessor extends InstrumentedWorkerHost implements OnModuleInit {
  private readonly logger = new Logger(ConnectorProcessor.name);

  constructor(
    private readonly monitor: ConnectorMonitor,
    @InjectQueue(QueueName.CONNECTOR) private readonly queue: Queue,
    @Inject(WORKER_CONFIG) private readonly config: WorkerConfig,
  ) {
    super();
  }

  async onModuleInit(): Promise<void> {
    // One scheduler for the whole fleet (upsert is idempotent across workers).
    await this.queue.upsertJobScheduler(
      MONITOR_SCHEDULER_ID,
      { every: this.config.CONNECTOR_MONITOR_INTERVAL_SECONDS * 1000 },
      {
        name: ConnectorMaintenanceJobName.MONITOR,
        data: createJobEnvelope({
          correlationId: MONITOR_SCHEDULER_ID,
          tenantId: null,
          payload: {},
        }),
        opts: { removeOnComplete: { count: 100 }, removeOnFail: { count: 100 }, attempts: 1 },
      },
    );
  }

  async handle(job: Job): Promise<unknown> {
    if (job.name === ConnectorMaintenanceJobName.MONITOR) return this.monitor.run();
    if (job.name === ConnectorMaintenanceJobName.INTEGRATION_HEALTH) {
      const parsed = integrationHealthJobSchema.safeParse(job.data);
      if (!parsed.success) throw new UnrecoverableError('Invalid integration health envelope');
      return this.monitor.checkIntegration(
        parsed.data.tenantId,
        parsed.data.payload.integrationId,
        parsed.data.correlationId,
      );
    }
    throw new UnrecoverableError(`Unsupported job name on ${QueueName.CONNECTOR} queue`);
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error): void {
    this.logger.warn(
      { jobId: job?.id, jobName: job?.name, reason: error.message },
      'Connector maintenance job failed',
    );
  }
}
