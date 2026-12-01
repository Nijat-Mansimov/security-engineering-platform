import { SsoDiscoveryController } from './sso-discovery.controller';
import { Module } from '@nestjs/common';
import { API_CONFIG, type ApiConfig } from '../../config/api-config';
import { AuditModule } from '../audit/audit.module';
import {
  EnterpriseIdentityController,
  ScimController,
  SessionsController,
} from './enterprise-identity.controllers';
import { EnterpriseIdentityService } from './enterprise-identity.service';
import {
  DisabledIdentityProviderAdmin,
  IDENTITY_PROVIDER_ADMIN,
  KeycloakIdentityProviderAdmin,
  type IdentityProviderAdmin,
} from './idp-admin.adapter';
import { ScimService } from './scim.service';

/** Enterprise SSO, SCIM, MFA policy and sessions (ADR-0018). */
@Module({
  imports: [AuditModule],
  controllers: [
    EnterpriseIdentityController,
    SessionsController,
    ScimController,
    SsoDiscoveryController,
  ],
  providers: [
    EnterpriseIdentityService,
    ScimService,
    {
      provide: IDENTITY_PROVIDER_ADMIN,
      inject: [API_CONFIG],
      useFactory: (config: ApiConfig): IdentityProviderAdmin =>
        config.IDP_ADMIN_URL
          ? new KeycloakIdentityProviderAdmin({
              baseUrl: config.IDP_ADMIN_URL,
              realm: config.IDP_ADMIN_REALM,
              authRealm: config.IDP_ADMIN_AUTH_REALM,
              clientId: config.IDP_ADMIN_CLIENT_ID,
              ...(config.IDP_ADMIN_CLIENT_SECRET
                ? { clientSecret: config.IDP_ADMIN_CLIENT_SECRET }
                : {}),
              ...(config.IDP_ADMIN_USERNAME ? { username: config.IDP_ADMIN_USERNAME } : {}),
              ...(config.IDP_ADMIN_PASSWORD ? { password: config.IDP_ADMIN_PASSWORD } : {}),
              publicIssuer: config.OIDC_ISSUER,
            })
          : new DisabledIdentityProviderAdmin(),
    },
  ],
})
export class EnterpriseIdentityModule {}
