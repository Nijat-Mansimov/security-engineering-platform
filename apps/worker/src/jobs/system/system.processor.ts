import { InstrumentedWorkerHost } from '../../infrastructure/job-telemetry';
import { OnWorkerEvent, Processor } from '@nestjs/bullmq';
import { Inject, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { QueueName, SystemJobName } from '@sep/shared-types';
import { Job, UnrecoverableError } from 'bullmq';
import { WORKER_CONFIG, WorkerConfig } from '../../config/worker-config';
import { SystemJobHandler } from './system-job.handler';

@Processor(QueueName.SYSTEM)
export class SystemProcessor extends InstrumentedWorkerHost implements OnApplicationBootstrap {
  private readonly logger = new Logger(SystemProcessor.name);

  constructor(
    private readonly handler: SystemJobHandler,
    @Inject(WORKER_CONFIG) private readonly config: WorkerConfig,
  ) {
    super();
  }

  onApplicationBootstrap(): void {
    this.worker.concurrency = this.config.WORKER_CONCURRENCY;
  }

  async handle(job: Job): Promise<unknown> {
    switch (job.name) {
      case SystemJobName.PING:
        return this.handler.ping(job.data, { id: job.id, attemptsMade: job.attemptsMade });
      default:
        throw new UnrecoverableError(`Unsupported job name on ${QueueName.SYSTEM} queue`);
    }
  }

  @OnWorkerEvent('completed')
  onCompleted(job: Job): void {
    this.logger.log({ jobId: job.id, jobName: job.name }, 'Job completed');
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error): void {
    // Never log job.data: future payloads may contain tenant content.
    this.logger.warn(
      {
        jobId: job?.id,
        jobName: job?.name,
        attemptsMade: job?.attemptsMade,
        reason: error.message,
      },
      'Job failed',
    );
  }
}
