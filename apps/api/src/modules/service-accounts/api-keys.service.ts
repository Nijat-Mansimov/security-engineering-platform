import { Injectable, Logger } from '@nestjs/common';
import { hashToken } from '@sep/crypto';
import {
  ServiceAccountStatus,
  TenantStatus,
  UserKind,
  UserStatus,
  setDbContext,
  setSecretLookup,
} from '@sep/database';
import { isEnabled, resolveEntitlements } from '@sep/entitlements';
import { EntitlementKey } from '@sep/shared-types';
import type { AuthenticatedPrincipal } from '../../common/auth/principal';
import { DatabaseService } from '../../infrastructure/database/database.service';

export const API_KEY_PREFIX = 'sep_key_';
const API_KEY_RE = /^sep_key_[A-Za-z0-9_-]{43}$/;
const LAST_USED_WRITE_INTERVAL_MS = 5 * 60_000;

export class InvalidApiKeyError extends Error {
  constructor(readonly reason: string) {
    super('Invalid API key');
    this.name = 'InvalidApiKeyError';
  }
}

export function looksLikeApiKey(token: string): boolean {
  return token.startsWith(API_KEY_PREFIX);
}

/**
 * Authenticates service-account API keys (ADR-0018). The key is looked up by
 * its hash before the tenant is known (SELECT-only policy), then everything
 * else is read in the key's tenant context.
 */
@Injectable()
export class ApiKeyAuthenticator {
  private readonly logger = new Logger(ApiKeyAuthenticator.name);

  constructor(private readonly db: DatabaseService) {}

  async authenticate(token: string): Promise<AuthenticatedPrincipal> {
    if (!API_KEY_RE.test(token)) throw new InvalidApiKeyError('malformed');
    const keyHash = hashToken(token);
    const result = await this.db.context({ tenantId: null, userId: null }, async (tx) => {
      await setSecretLookup(tx, { apiKeyHash: keyHash });
      const key = await tx.apiKey.findUnique({ where: { keyHash } });
      if (!key) return { error: 'unknown' as const };
      if (key.revokedAt) return { error: 'revoked' as const };
      if (key.expiresAt && key.expiresAt.getTime() <= Date.now())
        return { error: 'expired' as const };
      await setDbContext(tx, { tenantId: key.tenantId, userId: null });
      const account = await tx.serviceAccount.findUnique({
        where: { tenantId_id: { tenantId: key.tenantId, id: key.serviceAccountId } },
        include: {
          member: { select: { status: true, tenant: { select: { status: true } }, user: true } },
        },
      });
      if (
        !account ||
        account.status !== ServiceAccountStatus.ACTIVE ||
        account.member.status !== 'ACTIVE' ||
        account.member.tenant.status !== TenantStatus.ACTIVE ||
        account.member.user.status !== UserStatus.ACTIVE ||
        account.member.user.kind !== UserKind.SERVICE_ACCOUNT
      ) {
        return { error: 'disabled' as const };
      }
      const { values } = await resolveEntitlements(tx, key.tenantId);
      if (!isEnabled(values, EntitlementKey.SERVICE_ACCOUNTS))
        return { error: 'not_entitled' as const };
      if (!key.lastUsedAt || Date.now() - key.lastUsedAt.getTime() > LAST_USED_WRITE_INTERVAL_MS) {
        await tx.apiKey.update({
          where: { tenantId_id: { tenantId: key.tenantId, id: key.id } },
          data: { lastUsedAt: new Date() },
        });
      }
      return { key, account };
    });
    if ('error' in result) throw new InvalidApiKeyError(result.error ?? 'unknown');
    return {
      userId: result.account.userId,
      username: result.account.member.user.username,
      kind: 'service_account',
      serviceAccountTenantId: result.key.tenantId,
    };
  }
}
