import { Global, Inject, Module, OnModuleDestroy } from '@nestjs/common';
import { toRedisConnection } from '@sep/configuration';
import { Redis } from 'ioredis';
import { API_CONFIG, ApiConfig } from '../../config/api-config';
import { RateLimiterService } from '../../common/rate-limit/rate-limiter.service';

import { REDIS_CLIENT } from './redis.constants';

export { REDIS_CLIENT };

@Global()
@Module({
  providers: [
    {
      provide: REDIS_CLIENT,
      inject: [API_CONFIG],
      useFactory: (config: ApiConfig) =>
        new Redis({
          ...toRedisConnection(config),
          connectionName: 'sep-api',
          // Fail fast instead of queueing commands while disconnected.
          enableOfflineQueue: false,
          maxRetriesPerRequest: 1,
        }),
    },
    RateLimiterService,
  ],
  exports: [REDIS_CLIENT, RateLimiterService],
})
export class RedisModule implements OnModuleDestroy {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  async onModuleDestroy(): Promise<void> {
    if (this.redis.status === 'end') return;
    await this.redis.quit().catch(() => this.redis.disconnect());
  }
}
