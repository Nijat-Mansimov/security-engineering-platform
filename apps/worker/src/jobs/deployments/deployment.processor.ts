import { InstrumentedWorkerHost } from '../../infrastructure/job-telemetry';
import { OnWorkerEvent, Processor } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import {
  DeploymentJobName,
  QueueName,
  deploymentFinalizeJobSchema,
  deploymentJobSchema,
} from '@sep/shared-types';
import { Job, UnrecoverableError } from 'bullmq';
import { DeploymentRunner } from './deployment-runner';

@Processor(QueueName.DEPLOYMENT, { concurrency: 4 })
export class DeploymentProcessor extends InstrumentedWorkerHost {
  private readonly logger = new Logger(DeploymentProcessor.name);

  constructor(private readonly runner: DeploymentRunner) {
    super();
  }

  async handle(job: Job): Promise<unknown> {
    if (job.name === DeploymentJobName.EXECUTE) {
      const parsed = deploymentJobSchema.safeParse(job.data);
      if (!parsed.success) throw new UnrecoverableError('Invalid deployment job envelope');
      const lastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      return this.runner.execute(
        parsed.data.tenantId,
        parsed.data.payload.deploymentId,
        parsed.data.correlationId,
        lastAttempt,
      );
    }
    if (job.name === DeploymentJobName.FINALIZE) {
      const parsed = deploymentFinalizeJobSchema.safeParse(job.data);
      if (!parsed.success || !parsed.data.payload.connectorJobId) {
        throw new UnrecoverableError('Invalid deployment finalize envelope');
      }
      const { tenantId, payload, correlationId } = parsed.data;
      return this.runner.finalizeFromConnector(
        tenantId,
        payload.deploymentId,
        payload.connectorJobId!,
        correlationId,
      );
    }
    throw new UnrecoverableError(`Unsupported job name on ${QueueName.DEPLOYMENT} queue`);
  }

  @OnWorkerEvent('failed')
  async onFailed(job: Job | undefined, error: Error): Promise<void> {
    this.logger.warn(
      {
        jobId: job?.id,
        jobName: job?.name,
        attemptsMade: job?.attemptsMade,
        reason: error.message,
      },
      'Deployment job failed',
    );
    // Out of retries (or unrecoverable): never leave a deployment RUNNING.
    if (
      !job ||
      (job.attemptsMade < (job.opts.attempts ?? 1) && !(error instanceof UnrecoverableError))
    )
      return;
    const parsed = deploymentFinalizeJobSchema.safeParse(job.data);
    if (!parsed.success) return;
    const exhausted =
      error.name === 'RetryableDeploymentError' ? error.message : 'deployment.internal_error';
    await this.runner
      .finalize(parsed.data.tenantId, parsed.data.payload.deploymentId, parsed.data.correlationId, {
        succeeded: false,
        errorCode: exhausted,
        externalId: null,
        observed: null,
        via: job.name === DeploymentJobName.FINALIZE ? 'connector' : 'direct',
      })
      .catch(() => undefined);
  }
}
