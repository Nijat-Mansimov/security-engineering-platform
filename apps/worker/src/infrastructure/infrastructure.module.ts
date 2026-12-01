import { databaseUrlWithPool } from '@sep/configuration';
import { Global, Inject, Injectable, Module, OnModuleDestroy } from '@nestjs/common';
import { toRedisConnection } from '@sep/configuration';
import { PrismaClient } from '@sep/database';
import { Redis } from 'ioredis';
import { LoggerModule } from 'nestjs-pino';
import { WORKER_CONFIG, WorkerConfig } from '../config/worker-config';

/**
 * Phase 1: tenant-scoped job handlers must open a transaction and set the
 * tenant context from the job envelope before touching tenant-owned tables.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleDestroy {
  constructor(@Inject(WORKER_CONFIG) config: WorkerConfig) {
    super({ datasourceUrl: databaseUrlWithPool(config), log: ['warn', 'error'] });
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}

export const REDIS_CLIENT = Symbol('REDIS_CLIENT');

@Global()
@Module({
  imports: [
    LoggerModule.forRootAsync({
      inject: [WORKER_CONFIG],
      useFactory: (config: WorkerConfig) => ({
        pinoHttp: {
          level: config.LOG_LEVEL,
          base: { service: 'sep-worker' },
          autoLogging: false,
          redact: {
            paths: ['*.password', '*.token', '*.secret', 'req.headers.authorization'],
            censor: '[REDACTED]',
          },
        },
      }),
    }),
  ],
  providers: [
    PrismaService,
    {
      provide: REDIS_CLIENT,
      inject: [WORKER_CONFIG],
      useFactory: (config: WorkerConfig) =>
        new Redis({
          ...toRedisConnection(config),
          connectionName: 'sep-worker-health',
          enableOfflineQueue: false,
          maxRetriesPerRequest: 1,
        }),
    },
  ],
  exports: [PrismaService, REDIS_CLIENT],
})
export class InfrastructureModule implements OnModuleDestroy {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  async onModuleDestroy(): Promise<void> {
    if (this.redis.status === 'end') return;
    await this.redis.quit().catch(() => this.redis.disconnect());
  }
}
