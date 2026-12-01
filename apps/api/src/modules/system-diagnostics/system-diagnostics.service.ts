import { InjectQueue } from '@nestjs/bullmq';
import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import {
  ErrorCode,
  QueueName,
  SystemJobName,
  createJobEnvelope,
  type SystemPingJob,
  type SystemPingResult,
} from '@sep/shared-types';
import type { Queue } from 'bullmq';
import { QueuePingResultDto } from './dto/queue-ping-result.dto';
import { SystemQueueEvents } from './system-queue-events.provider';

export const QUEUE_PING_TIMEOUT_MS = 10_000;

@Injectable()
export class SystemDiagnosticsService {
  private readonly logger = new Logger(SystemDiagnosticsService.name);

  constructor(
    @InjectQueue(QueueName.SYSTEM) private readonly queue: Queue,
    private readonly queueEvents: SystemQueueEvents,
  ) {}

  /** Enqueues a system.ping job and waits for the worker to complete it. */
  async queuePing(correlationId: string): Promise<QueuePingResultDto> {
    const envelope: SystemPingJob = createJobEnvelope({
      correlationId,
      tenantId: null,
      payload: {},
    });
    const started = Date.now();

    await this.queueEvents.events.waitUntilReady();
    const job = await this.queue.add(SystemJobName.PING, envelope);
    this.logger.log({ jobId: job.id, requestId: correlationId }, 'Diagnostics queue ping enqueued');

    try {
      const result = (await job.waitUntilFinished(
        this.queueEvents.events,
        QUEUE_PING_TIMEOUT_MS,
      )) as SystemPingResult;
      return {
        jobId: String(job.id),
        status: 'completed',
        systemCheckId: result.systemCheckId,
        processedAt: result.processedAt,
        roundTripMs: Date.now() - started,
      };
    } catch (error) {
      const timedOut = error instanceof Error && /timed out/i.test(error.message);
      this.logger.warn(
        { jobId: job.id, requestId: correlationId, timedOut },
        'Diagnostics queue ping did not complete',
      );
      throw new HttpException(
        timedOut
          ? { code: ErrorCode.JOB_TIMEOUT, message: 'Job did not complete in time' }
          : { code: ErrorCode.SERVICE_UNAVAILABLE, message: 'Job failed' },
        timedOut ? HttpStatus.GATEWAY_TIMEOUT : HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
  }
}
