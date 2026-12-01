import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { SsoConnectionStatus } from '@sep/database';
import { resolveEntitlements } from '@sep/entitlements';
import {
  EntitlementKey,
  ErrorCode,
  UNLIMITED,
  UsageMetric,
  usagePeriodStart,
} from '@sep/shared-types';
import type { FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { DatabaseService } from '../../infrastructure/database/database.service';
import { REDIS_CLIENT } from '../../infrastructure/redis/redis.constants';

const CACHE_TTL_MS = 30_000;
const MFA_AMR = new Set(['otp', 'mfa', 'hwk', 'swk', 'totp']);

export interface TenantPolicySnapshot {
  sso: { alias: string; enforced: boolean; ownerBypass: boolean } | null;
  requireMfa: boolean;
  acceptedAcr: string[];
  apiRequestLimit: number;
}

/** Redis key holding a tenant's API request count for the current month. */
export function apiUsageKey(tenantId: string, now = new Date()): string {
  const period = usagePeriodStart(now).toISOString().slice(0, 7);
  return `sep:usage:${UsageMetric.API_REQUESTS}:${tenantId}:${period}`;
}

/**
 * Per-tenant access policies evaluated after authorization (ADR-0017,
 * ADR-0018): enforced enterprise SSO, MFA requirement and the monthly API
 * request quota. Policies are cached for 30 s per process.
 */
@Injectable()
export class TenantPolicyGuard implements CanActivate {
  private readonly logger = new Logger(TenantPolicyGuard.name);
  private readonly cache = new Map<string, { at: number; value: TenantPolicySnapshot }>();

  constructor(
    private readonly db: DatabaseService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  /** Drops the cached policy of a tenant (after SSO/MFA/plan changes in this process). */
  invalidate(tenantId: string): void {
    this.cache.delete(tenantId);
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<FastifyRequest>();
    const authz = request.authz;
    const principal = request.principal;
    if (!authz || !principal) return true; // public, authenticated-only and operator routes
    const policy = await this.policy(authz.tenantId);

    if (principal.kind !== 'service_account') {
      const isOwner = authz.permissions.has('tenant.billing.manage');
      if (policy.sso?.enforced && principal.session?.identityProvider !== policy.sso.alias) {
        if (!(policy.sso.ownerBypass && isOwner)) {
          throw new ForbiddenException({
            code: ErrorCode.SSO_REQUIRED,
            message: 'This workspace requires signing in with its enterprise identity provider',
            details: [{ field: 'idp', message: policy.sso.alias }],
          });
        }
      }
      if (policy.requireMfa && !this.mfaSatisfied(principal.session, policy.acceptedAcr)) {
        throw new ForbiddenException({
          code: ErrorCode.MFA_REQUIRED,
          message: 'This workspace requires multi-factor authentication',
        });
      }
    }

    if (policy.apiRequestLimit !== UNLIMITED) {
      const used = await this.countRequest(authz.tenantId);
      if (used !== null && used > policy.apiRequestLimit) {
        throw new HttpException(
          {
            code: ErrorCode.QUOTA_EXCEEDED,
            message: 'The monthly API request quota of this workspace is used up',
            details: [
              {
                field: EntitlementKey.API_REQUESTS_MONTHLY,
                message: `limit ${policy.apiRequestLimit}`,
              },
            ],
          },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    } else {
      void this.countRequest(authz.tenantId);
    }
    return true;
  }

  mfaSatisfied(
    session: { amr: string[]; acr: string | null } | undefined,
    acceptedAcr: string[],
  ): boolean {
    if (!session) return false;
    if (session.amr.some((m) => MFA_AMR.has(m.toLowerCase()))) return true;
    return session.acr !== null && acceptedAcr.includes(session.acr);
  }

  /** Increments the monthly counter; null when Redis is unavailable (fail open, like rate limiting). */
  private async countRequest(tenantId: string): Promise<number | null> {
    try {
      const key = apiUsageKey(tenantId);
      const results = await this.redis
        .multi()
        .incr(key)
        .expire(key, 40 * 24 * 3600)
        .exec();
      return Number(results?.[0]?.[1] ?? 0);
    } catch (error) {
      this.logger.warn(
        { reason: (error as Error).message },
        'API usage counter unavailable — allowing',
      );
      return null;
    }
  }

  private async policy(tenantId: string): Promise<TenantPolicySnapshot> {
    const cached = this.cache.get(tenantId);
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.value;
    const value = await this.db.tenant(tenantId, null, async (tx) => {
      const [sso, security, entitlements] = await Promise.all([
        tx.tenantSsoConnection.findUnique({ where: { tenantId } }),
        tx.tenantSecurityPolicy.findUnique({ where: { tenantId } }),
        resolveEntitlements(tx, tenantId),
      ]);
      return {
        sso:
          sso && sso.status === SsoConnectionStatus.ACTIVE
            ? { alias: sso.alias, enforced: sso.enforced, ownerBypass: sso.ownerBypass }
            : null,
        requireMfa: security?.requireMfa ?? false,
        acceptedAcr: security?.acceptedAcr ?? [],
        apiRequestLimit: entitlements.values[EntitlementKey.API_REQUESTS_MONTHLY],
      };
    });
    this.cache.set(tenantId, { at: Date.now(), value });
    return value;
  }
}
