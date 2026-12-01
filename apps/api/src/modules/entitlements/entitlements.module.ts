import { Global, Module } from '@nestjs/common';
import { TenantPolicyGuard } from '../../common/auth/tenant-policy.guard';
import { EntitlementService } from './entitlement.service';

/** Global: entitlement checks and the tenant policy guard (ADR-0017, ADR-0018). */
@Global()
@Module({
  providers: [EntitlementService, TenantPolicyGuard],
  exports: [EntitlementService, TenantPolicyGuard],
})
export class EntitlementsModule {}
