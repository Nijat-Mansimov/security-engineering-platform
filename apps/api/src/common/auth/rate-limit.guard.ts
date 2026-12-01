import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ErrorCode } from '@sep/shared-types';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { RateLimiterService } from '../rate-limit/rate-limiter.service';
import { SKIP_RATE_LIMIT } from './auth.decorators';

/** Per-client-IP rate limit, evaluated before authentication (also throttles token guessing). */
@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly limiter: RateLimiterService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const skip = this.reflector.getAllAndOverride<boolean | undefined>(SKIP_RATE_LIMIT, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (skip) return true;

    const http = context.switchToHttp();
    const request = http.getRequest<FastifyRequest>();
    const decision = await this.limiter.consume(`ip:${request.ip}`);
    if (!decision.allowed) {
      void http
        .getResponse<FastifyReply>()
        .header('retry-after', String(decision.retryAfterSeconds));
      throw new HttpException(
        { code: ErrorCode.RATE_LIMITED, message: 'Too many requests' },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return true;
  }
}
