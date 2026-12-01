import { Inject, Injectable, Logger } from '@nestjs/common';
import { runHealthChecks, type HealthReport } from '@sep/shared-types';
import type { Redis } from 'ioredis';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { REDIS_CLIENT } from '../../infrastructure/redis/redis.module';

@Injectable()
export class HealthService {
  private readonly logger = new Logger(HealthService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  readiness(): Promise<HealthReport> {
    return runHealthChecks(
      {
        database: () => this.prisma.$queryRaw`SELECT 1`,
        redis: () => this.redis.ping(),
      },
      {
        timeoutMs: 2000,
        onFailure: (component, error) =>
          this.logger.warn(
            { component, reason: error instanceof Error ? error.message : 'unknown' },
            'Readiness probe failed',
          ),
      },
    );
  }
}
