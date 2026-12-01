import { getQueueToken } from '@nestjs/bullmq';
import { WorkerHost } from '@nestjs/bullmq';
import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { ServiceMetrics, captureError, runInJobSpan, startMetricsServer } from '@sep/observability';
import { QueueName } from '@sep/shared-types';
import type { Job, Queue } from 'bullmq';
import type { Server } from 'node:http';
import { WORKER_CONFIG, type WorkerConfig } from '../config/worker-config';

/** Process-wide worker metrics (ADR-0020). */
export const WORKER_METRICS = new ServiceMetrics(process.env.OTEL_SERVICE_NAME ?? 'sep-worker');

/**
 * Base class of every BullMQ processor: each job runs in a span that continues
 * the enqueuing request's trace, and outcome/duration are recorded. Payloads
 * are never recorded; final failures go to Sentry (if configured).
 */
export abstract class InstrumentedWorkerHost extends WorkerHost {
  abstract handle(job: Job): Promise<unknown>;

  async process(job: Job): Promise<unknown> {
    const queue = job.queueName;
    const started = process.hrtime.bigint();
    const traceparent = (job.data as { traceparent?: unknown } | undefined)?.traceparent;
    try {
      const result = await runInJobSpan(
        job.name,
        typeof traceparent === 'string' ? traceparent : undefined,
        {
          'messaging.destination.name': queue,
          'messaging.message.id': String(job.id ?? ''),
          'job.attempt': job.attemptsMade + 1,
        },
        () => this.handle(job),
      );
      WORKER_METRICS.jobs.inc({ queue, job: job.name, outcome: 'completed' });
      return result;
    } catch (error) {
      const final = job.attemptsMade + 1 >= (job.opts?.attempts ?? 1);
      WORKER_METRICS.jobs.inc({ queue, job: job.name, outcome: final ? 'failed' : 'retry' });
      if (final) captureError(error, { queue, job: job.name });
      throw error;
    } finally {
      WORKER_METRICS.jobDuration.observe(
        { queue, job: job.name },
        Number(process.hrtime.bigint() - started) / 1e9,
      );
    }
  }
}

/** Queue depth gauges and the internal metrics listener. */
@Injectable()
export class WorkerMetricsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WorkerMetricsService.name);
  private timer: NodeJS.Timeout | null = null;
  private server: Server | null = null;

  constructor(
    private readonly moduleRef: ModuleRef,
    @Inject(WORKER_CONFIG) private readonly config: WorkerConfig,
  ) {}

  onModuleInit(): void {
    if (this.config.METRICS_PORT === 0) return;
    this.server = startMetricsServer(WORKER_METRICS, this.config.METRICS_PORT);
    this.timer = setInterval(() => void this.collect(), 15_000);
    this.timer.unref();
    void this.collect();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.server?.close();
  }

  async collect(): Promise<void> {
    for (const name of Object.values(QueueName)) {
      try {
        const queue = this.moduleRef.get<Queue>(getQueueToken(name), { strict: false });
        const counts = await queue.getJobCounts(
          'waiting',
          'active',
          'delayed',
          'failed',
          'completed',
        );
        for (const [state, value] of Object.entries(counts))
          WORKER_METRICS.queueDepth.set({ queue: name, state }, value);
      } catch (error) {
        this.logger.debug(
          { queue: name, reason: (error as Error).message },
          'queue metrics unavailable',
        );
      }
    }
  }
}
