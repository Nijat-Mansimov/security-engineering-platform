import { InstrumentedWorkerHost } from '../../infrastructure/job-telemetry';
import { OnWorkerEvent, Processor } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { DetectionJobName, QueueName, detectionRepositoryJobSchema } from '@sep/shared-types';
import { Job, UnrecoverableError } from 'bullmq';
import { GitJobHandler } from '../git/git-job.handler';
import { RuleIndexer } from './rule-indexer';

@Processor(QueueName.DETECTION, { concurrency: 2 })
export class DetectionProcessor extends InstrumentedWorkerHost {
  private readonly logger = new Logger(DetectionProcessor.name);

  constructor(
    private readonly indexer: RuleIndexer,
    private readonly git: GitJobHandler,
  ) {
    super();
  }

  async handle(job: Job): Promise<unknown> {
    const parsed = detectionRepositoryJobSchema.safeParse(job.data);
    if (!parsed.success) throw new UnrecoverableError('Invalid detection job envelope');
    const { tenantId, payload } = parsed.data;
    switch (job.name) {
      case DetectionJobName.INDEX_REPOSITORY:
        return this.indexer.index(
          (await this.git.clientForTenant(tenantId)).client,
          tenantId,
          payload.repositoryId,
        );
      case DetectionJobName.SYNC_REPOSITORY_SEARCH:
        return { documents: await this.indexer.syncSearch(tenantId, payload.repositoryId) };
      case DetectionJobName.DELETE_REPOSITORY_SEARCH:
        await this.indexer.deleteFromSearch(payload.repositoryId);
        return { deleted: true };
      default:
        throw new UnrecoverableError(`Unsupported job name on ${QueueName.DETECTION} queue`);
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
      'Detection job failed',
    );
  }
}
