import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { API_CONFIG, type ApiConfig } from '../../config/api-config';
import { REDIS_CLIENT } from '../../infrastructure/redis/redis.constants';

export interface RateLimitDecision {
  allowed: boolean;
  retryAfterSeconds: number;
}

/**
 * Fixed-window counter in Redis. Fails open when Redis is unreachable: rate
 * limiting is abuse protection, not an authorization control.
 */
@Injectable()
export class RateLimiterService {
  private readonly logger = new Logger(RateLimiterService.name);

  constructor(
    @Inject(API_CONFIG) private readonly config: ApiConfig,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  async consume(key: string): Promise<RateLimitDecision> {
    if (!this.config.RATE_LIMIT_ENABLED) return { allowed: true, retryAfterSeconds: 0 };
    const windowSeconds = this.config.RATE_LIMIT_WINDOW_SECONDS;
    const nowSeconds = Math.floor(Date.now() / 1000);
    const redisKey = `sep:rl:${key}:${Math.floor(nowSeconds / windowSeconds)}`;
    try {
      const results = await this.redis
        .multi()
        .incr(redisKey)
        .expire(redisKey, windowSeconds + 1)
        .exec();
      const count = Number(results?.[0]?.[1] ?? 0);
      return {
        allowed: count <= this.config.RATE_LIMIT_MAX_REQUESTS,
        retryAfterSeconds: windowSeconds - (nowSeconds % windowSeconds),
      };
    } catch (error) {
      this.logger.warn({ reason: (error as Error).message }, 'Rate limiter unavailable — allowing');
      return { allowed: true, retryAfterSeconds: 0 };
    }
  }
}
