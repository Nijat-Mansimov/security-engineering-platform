import { InstrumentedWorkerHost } from '../../infrastructure/job-telemetry';
import { OnWorkerEvent, Processor } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { GitJobName, QueueName } from '@sep/shared-types';
import { Job, UnrecoverableError } from 'bullmq';
import { GitJobHandler } from './git-job.handler';

@Processor(QueueName.GIT, { concurrency: 4 })
export class GitProcessor extends InstrumentedWorkerHost {
  private readonly logger = new Logger(GitProcessor.name);

  constructor(private readonly handler: GitJobHandler) {
    super();
  }

  async handle(job: Job): Promise<unknown> {
    switch (job.name) {
      case GitJobName.SYNC_ACCESS:
        return this.handler.syncAccess(job.data);
      case GitJobName.PUSH_RECEIVED:
        return this.handler.pushReceived(job.data);
      case GitJobName.RENAME_ORGANIZATION:
        return this.handler.renameOrganization(job.data);
      default:
        throw new UnrecoverableError(`Unsupported job name on ${QueueName.GIT} queue`);
    }
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error): void {
    this.logger.warn(
      {
        jobId: job?.id,
        jobName: job?.name,
        attemptsMade: job?.attemptsMade,
        reason: error.message,
      },
      'Git job failed',
    );
  }
}
