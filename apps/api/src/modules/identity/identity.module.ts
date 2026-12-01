import { Module } from '@nestjs/common';
import { API_CONFIG, type ApiConfig } from '../../config/api-config';
import { AuditModule } from '../audit/audit.module';
import { TenancyModule } from '../tenancy/tenancy.module';
import { IDENTITY_PROVIDER_ADAPTER } from './identity-provider.adapter';
import { IdentityService } from './identity.service';
import { OidcJwtIdentityProviderAdapter } from './oidc-jwt.adapter';

@Module({
  imports: [AuditModule, TenancyModule],
  providers: [
    IdentityService,
    {
      provide: IDENTITY_PROVIDER_ADAPTER,
      inject: [API_CONFIG],
      useFactory: (config: ApiConfig) =>
        new OidcJwtIdentityProviderAdapter({
          issuer: config.OIDC_ISSUER,
          audience: config.OIDC_AUDIENCE,
          ...(config.OIDC_JWKS_URI ? { jwksUri: config.OIDC_JWKS_URI } : {}),
          algorithms: config.OIDC_ALGORITHMS,
          clockToleranceSeconds: config.OIDC_CLOCK_TOLERANCE_SECONDS,
        }),
    },
  ],
  exports: [IdentityService, IDENTITY_PROVIDER_ADAPTER],
})
export class IdentityModule {}
