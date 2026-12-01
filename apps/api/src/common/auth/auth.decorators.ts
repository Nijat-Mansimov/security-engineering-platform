import { SetMetadata, applyDecorators } from '@nestjs/common';
import { ApiBearerAuth } from '@nestjs/swagger';
import type { Permission } from '@sep/shared-types';

/**
 * Every route MUST carry exactly one of these access decorators (method or
 * class level). Routes without one are rejected at runtime (fail closed) and by
 * the route-metadata test.
 */
export const ACCESS_METADATA = 'sep:access';

export type AccessRule =
  | { kind: 'public' }
  | { kind: 'authenticated' }
  | { kind: 'tenant-member'; params: ResourceParams }
  | { kind: 'permission'; permission: Permission; params: ResourceParams }
  | { kind: 'platform-operator' };

export interface ResourceParams {
  tenant: string;
  organization?: string;
  team?: string;
  repository?: string;
}

const DEFAULT_PARAMS: ResourceParams = { tenant: 'tenantId' };

/** No authentication (health probes, diagnostics with their own guard). */
export const Public = () => SetMetadata(ACCESS_METADATA, { kind: 'public' } satisfies AccessRule);

/** Any authenticated, active user. */
export const Authenticated = () =>
  applyDecorators(
    SetMetadata(ACCESS_METADATA, { kind: 'authenticated' } satisfies AccessRule),
    ApiBearerAuth(),
  );

/**
 * Active member of the tenant in the route. The handler's service MUST perform
 * its own scope-specific permission check (used where the target scope comes
 * from the request body, e.g. role assignments).
 */
export const RequireTenantMember = (params: Partial<ResourceParams> = {}) =>
  applyDecorators(
    SetMetadata(ACCESS_METADATA, {
      kind: 'tenant-member',
      params: { ...DEFAULT_PARAMS, ...params },
    } satisfies AccessRule),
    ApiBearerAuth(),
  );

/**
 * Permission evaluated on the resource identified by route params, with
 * inheritance tenant -> organization -> team. Organization/team params are
 * optional; when present they are verified to belong to the tenant.
 */
export const RequirePermission = (permission: Permission, params: Partial<ResourceParams> = {}) =>
  applyDecorators(
    SetMetadata(ACCESS_METADATA, {
      kind: 'permission',
      permission,
      params: { ...DEFAULT_PARAMS, ...params },
    } satisfies AccessRule),
    ApiBearerAuth(),
  );

/** Platform staff only (`platform_operators`, humans). Cross-tenant operator API (ADR-0017). */
export const RequirePlatformOperator = () =>
  applyDecorators(
    SetMetadata(ACCESS_METADATA, { kind: 'platform-operator' } satisfies AccessRule),
    ApiBearerAuth(),
  );

export const SKIP_RATE_LIMIT = 'sep:skip-rate-limit';
/** Exclude a route from rate limiting (orchestrator health probes only). */
export const SkipRateLimit = () => SetMetadata(SKIP_RATE_LIMIT, true);
