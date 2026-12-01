import { Controller, Get, HttpStatus, Inject, Logger, Res } from '@nestjs/common';
import { runHealthChecks, type HealthReport } from '@sep/shared-types';
import type { FastifyReply } from 'fastify';
import type { Redis } from 'ioredis';
import { PrismaService, REDIS_CLIENT } from '../infrastructure/infrastructure.module';
import { SystemProcessor } from '../jobs/system/system.processor';

/** Internal-only probe endpoint (not published outside the container network). */
@Controller('health')
export class HealthController {
  private readonly logger = new Logger(HealthController.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly systemProcessor: SystemProcessor,
  ) {}

  @Get('live')
  live(): { status: 'ok' } {
    return { status: 'ok' };
  }

  @Get('ready')
  async ready(@Res({ passthrough: true }) reply: FastifyReply): Promise<HealthReport> {
    const report = await runHealthChecks(
      {
        database: () => this.prisma.$queryRaw`SELECT 1`,
        redis: () => this.redis.ping(),
        systemQueueWorker: async () => {
          if (!this.systemProcessor.worker.isRunning()) throw new Error('worker not running');
        },
      },
      {
        onFailure: (component, error) =>
          this.logger.warn(
            { component, reason: error instanceof Error ? error.message : 'unknown' },
            'Readiness probe failed',
          ),
      },
    );
    if (report.status !== 'ok') void reply.status(HttpStatus.SERVICE_UNAVAILABLE);
    return report;
  }
}
