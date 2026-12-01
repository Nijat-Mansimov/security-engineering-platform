import { ForbiddenException, HttpException, HttpStatus, Injectable } from '@nestjs/common';
import type { DbTransaction } from '@sep/database';
import {
  consumeMonthly,
  isEnabled,
  monthlyUsage,
  resolveEntitlements,
  withinLimit,
  type EffectiveEntitlements,
} from '@sep/entitlements';
import {
  ENTITLEMENT_CATALOG,
  EntitlementKey,
  ErrorCode,
  UNLIMITED,
  UsageMetric,
} from '@sep/shared-types';
import { countPrivateRepositories } from './usage-counts';
import { DatabaseService } from '../../infrastructure/database/database.service';

export function quotaExceeded(key: EntitlementKey, limit: number): HttpException {
  return new HttpException(
    {
      code: ErrorCode.QUOTA_EXCEEDED,
      message: `The plan limit for ${ENTITLEMENT_CATALOG[key].description.toLowerCase()} (${limit}) is reached`,
      details: [{ field: key, message: `limit ${limit}` }],
    },
    HttpStatus.PAYMENT_REQUIRED,
  );
}

export function featureNotAvailable(key: EntitlementKey): ForbiddenException {
  return new ForbiddenException({
    code: ErrorCode.FEATURE_NOT_AVAILABLE,
    message: `${ENTITLEMENT_CATALOG[key].description} is not included in the current plan`,
    details: [{ field: key, message: 'not entitled' }],
  });
}

/**
 * Entitlement checks (ADR-0017, master prompt §11). Plans are data; callers
 * ask for feature keys only. The *InTx variants run inside the caller's
 * tenant transaction so a check and the change it guards commit together.
 */
@Injectable()
export class EntitlementService {
  constructor(private readonly db: DatabaseService) {}

  /** `entitlementService.hasFeature(tenantId, featureKey)` from the master prompt. */
  hasFeature(tenantId: string, featureKey: EntitlementKey): Promise<boolean> {
    return this.db.tenant(tenantId, null, async (tx) =>
      isEnabled((await resolveEntitlements(tx, tenantId)).values, featureKey),
    );
  }

  effective(tenantId: string): Promise<EffectiveEntitlements> {
    return this.db.tenant(tenantId, null, (tx) => resolveEntitlements(tx, tenantId));
  }

  effectiveInTx(tx: DbTransaction, tenantId: string): Promise<EffectiveEntitlements> {
    return resolveEntitlements(tx, tenantId);
  }

  async assertFeatureInTx(tx: DbTransaction, tenantId: string, key: EntitlementKey): Promise<void> {
    const { values } = await resolveEntitlements(tx, tenantId);
    if (!isEnabled(values, key)) throw featureNotAvailable(key);
  }

  /** Throws 402 QUOTA_EXCEEDED unless `current + increment` fits the limit. */
  async assertWithinLimitInTx(
    tx: DbTransaction,
    tenantId: string,
    key: EntitlementKey,
    current: number,
    increment = 1,
  ): Promise<void> {
    const { values } = await resolveEntitlements(tx, tenantId);
    if (
      values[key] === 0 &&
      ENTITLEMENT_CATALOG[key].kind === 'limit' &&
      increment > 0 &&
      current === 0
    ) {
      // A zero limit means the feature is not part of the plan.
      throw featureNotAvailable(key);
    }
    if (!withinLimit(values, key, current, increment)) throw quotaExceeded(key, values[key]);
  }

  /** Consumes a monthly quota atomically (e.g. conversions). */
  async consumeMonthlyInTx(
    tx: DbTransaction,
    tenantId: string,
    key: EntitlementKey,
    amount = 1,
  ): Promise<void> {
    const metric = ENTITLEMENT_CATALOG[key].metric;
    if (!metric) throw new Error(`${key} has no usage metric`);
    const { values } = await resolveEntitlements(tx, tenantId);
    const used = await consumeMonthly(tx, tenantId, metric, amount, values[key]);
    if (used === null) throw quotaExceeded(key, values[key]);
  }

  /** Refuses new Git data while the measured storage is at or over the limit. */
  async assertStorageAvailableInTx(tx: DbTransaction, tenantId: string): Promise<void> {
    const { values } = await resolveEntitlements(tx, tenantId);
    const limit = values[EntitlementKey.STORAGE_BYTES];
    if (limit === UNLIMITED) return;
    if ((await monthlyUsage(tx, tenantId, UsageMetric.STORAGE_BYTES)) >= limit) {
      throw quotaExceeded(EntitlementKey.STORAGE_BYTES, limit);
    }
  }

  /** Private/internal repository limit and storage, for create, fork, transfer-in and visibility changes. */
  async assertRepositoryAllowedInTx(
    tx: DbTransaction,
    tenantId: string,
    visibility: string,
    newRepository: boolean,
  ): Promise<void> {
    if (visibility !== 'PUBLIC') {
      await this.assertWithinLimitInTx(
        tx,
        tenantId,
        EntitlementKey.PRIVATE_REPOSITORIES_MAX,
        await countPrivateRepositories(tx, tenantId),
      );
    }
    if (newRepository) await this.assertStorageAvailableInTx(tx, tenantId);
  }
}
