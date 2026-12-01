import { createHash, timingSafeEqual } from 'node:crypto';
import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { API_CONFIG, ApiConfig } from '../../config/api-config';

export const DIAGNOSTICS_TOKEN_HEADER = 'x-diagnostics-token';

function constantTimeEquals(a: string, b: string): boolean {
  // Hash first so inputs of different length compare in constant time.
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}

/**
 * Protects operational diagnostics until platform authentication exists
 * (Phase 1). When diagnostics are disabled the routes behave as non-existent.
 */
@Injectable()
export class DiagnosticsTokenGuard implements CanActivate {
  constructor(@Inject(API_CONFIG) private readonly config: ApiConfig) {}

  canActivate(context: ExecutionContext): boolean {
    const expected = this.config.DIAGNOSTICS_TOKEN;
    if (!this.config.DIAGNOSTICS_ENABLED || !expected) {
      throw new NotFoundException();
    }
    const request = context.switchToHttp().getRequest<FastifyRequest>();
    const provided = request.headers[DIAGNOSTICS_TOKEN_HEADER];
    if (typeof provided !== 'string' || !constantTimeEquals(provided, expected)) {
      throw new UnauthorizedException();
    }
    return true;
  }
}
