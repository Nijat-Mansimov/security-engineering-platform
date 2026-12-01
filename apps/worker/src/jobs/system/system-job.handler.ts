import { Injectable } from '@nestjs/common';
import { SystemCheckKind, SystemCheckStatus } from '@sep/database';
import { systemPingJobSchema, type SystemPingResult } from '@sep/shared-types';
import { UnrecoverableError } from 'bullmq';
import { PrismaService } from '../../infrastructure/infrastructure.module';

export interface JobContext {
  id: string | undefined;
  attemptsMade: number;
}

/**
 * Business logic for system jobs, kept independent of BullMQ so it can be
 * unit-tested. Invalid payloads are not retried (UnrecoverableError).
 */
@Injectable()
export class SystemJobHandler {
  constructor(private readonly prisma: PrismaService) {}

  async ping(data: unknown, job: JobContext): Promise<SystemPingResult> {
    const parsed = systemPingJobSchema.safeParse(data);
    if (!parsed.success) {
      throw new UnrecoverableError('Invalid system.ping job envelope');
    }
    const envelope = parsed.data;
    const row = await this.prisma.systemCheck.create({
      data: {
        kind: SystemCheckKind.QUEUE_PING,
        status: SystemCheckStatus.SUCCEEDED,
        correlationId: envelope.correlationId,
        details: { jobId: job.id ?? null, attempt: job.attemptsMade + 1 },
      },
      select: { id: true, createdAt: true },
    });
    return { systemCheckId: row.id, processedAt: row.createdAt.toISOString() };
  }
}
