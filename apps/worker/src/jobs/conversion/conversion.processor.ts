import { InstrumentedWorkerHost } from '../../infrastructure/job-telemetry';
import { OnWorkerEvent, Processor } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { ConversionJobName, QueueName, conversionRunJobSchema } from '@sep/shared-types';
import { Job, UnrecoverableError } from 'bullmq';
import { ConversionRunner } from './conversion-runner';

@Processor(QueueName.CONVERSION, { concurrency: 4 })
export class ConversionProcessor extends InstrumentedWorkerHost {
  private readonly logger = new Logger(ConversionProcessor.name);

  constructor(private readonly runner: ConversionRunner) {
    super();
  }

  async handle(job: Job): Promise<unknown> {
    if (job.name !== ConversionJobName.RUN) {
      throw new UnrecoverableError(`Unsupported job name on ${QueueName.CONVERSION} queue`);
    }
    const parsed = conversionRunJobSchema.safeParse(job.data);
    if (!parsed.success || !parsed.data.tenantId) {
      throw new UnrecoverableError('Invalid conversion job envelope');
    }
    const { tenantId, payload, correlationId } = parsed.data;
    const lastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
    return this.runner.run(tenantId, payload.conversionId, correlationId, lastAttempt);
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error): void {
    // Never log the job payload (it only holds ids, but keep the rule uniform).
    this.logger.warn(
      {
        jobId: job?.id,
        jobName: job?.name,
        attemptsMade: job?.attemptsMade,
        reason: error.message,
      },
      'Conversion job failed',
    );
  }
}
