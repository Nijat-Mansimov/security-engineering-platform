import { DynamicModule, Module, ValidationPipe } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_PIPE } from '@nestjs/core';
import { AuthenticationGuard } from './common/auth/authentication.guard';
import { AuthorizationGuard } from './common/auth/authorization.guard';
import { RateLimitGuard } from './common/auth/rate-limit.guard';
import { TenantPolicyGuard } from './common/auth/tenant-policy.guard';
import { EntitlementsModule } from './modules/entitlements/entitlements.module';
import { ServiceAccountsModule } from './modules/service-accounts/service-accounts.module';
import { BillingModule } from './modules/billing/billing.module';
import { PlatformModule } from './modules/platform/platform.module';
import { EnterpriseIdentityModule } from './modules/enterprise-identity/enterprise-identity.module';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { LoggingModule } from './common/logging/logging.module';
import { ApiConfig } from './config/api-config';
import { ConfigModule } from './config/config.module';
import { PrismaModule } from './infrastructure/prisma/prisma.module';
import { MetricsModule } from './infrastructure/metrics/metrics.module';
import { QueueModule } from './infrastructure/queue/queue.module';
import { RedisModule } from './infrastructure/redis/redis.module';
import { AuditModule } from './modules/audit/audit.module';
import { AuthorizationModule } from './modules/authorization/authorization.module';
import { DomainEventsModule } from './common/events/domain-events';
import { GitModule } from './modules/git/git.module';
import { DetectionModule } from './modules/detection/detection.module';
import { ConversionsModule } from './modules/conversions/conversions.module';
import { ConverterModule } from './infrastructure/converter/converter.module';
import { IntegrationsInfraModule } from './infrastructure/integrations/integrations-infra.module';
import { ConnectorsModule } from './modules/connectors/connectors.module';
import { DeploymentsModule } from './modules/deployments/deployments.module';
import { IntegrationsModule } from './modules/integrations/integrations.module';
import { WebhooksModule } from './modules/webhooks/webhooks.module';
import { HealthModule } from './modules/health/health.module';
import { IdentityModule } from './modules/identity/identity.module';
import { SystemDiagnosticsModule } from './modules/system-diagnostics/system-diagnostics.module';
import { TenancyModule } from './modules/tenancy/tenancy.module';
import { UsersModule } from './modules/users/users.module';

/**
 * Root module. Business modules (tenants, repositories, rules, conversions,
 * integrations, deployments, ...) are added under src/modules in later phases
 * and must only talk to each other through exported services.
 */
@Module({})
export class AppModule {
  static register(config: ApiConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [
        ConfigModule.forRoot(config),
        LoggingModule,
        MetricsModule,
        PrismaModule,
        RedisModule,
        QueueModule,
        ConverterModule,
        IntegrationsInfraModule,
        EntitlementsModule,
        ServiceAccountsModule,
        HealthModule,
        SystemDiagnosticsModule,
        AuditModule,
        AuthorizationModule,
        IdentityModule,
        TenancyModule,
        UsersModule,
        DomainEventsModule,
        GitModule,
        DetectionModule,
        ConversionsModule,
        IntegrationsModule,
        ConnectorsModule,
        DeploymentsModule,
        WebhooksModule,
        BillingModule,
        PlatformModule,
        EnterpriseIdentityModule,
      ],
      providers: [
        { provide: APP_FILTER, useClass: AllExceptionsFilter },
        // Order matters: rate limit -> authenticate -> authorize (deny by default).
        { provide: APP_GUARD, useClass: RateLimitGuard },
        { provide: APP_GUARD, useClass: AuthenticationGuard },
        { provide: APP_GUARD, useClass: AuthorizationGuard },
        { provide: APP_GUARD, useExisting: TenantPolicyGuard },
        {
          provide: APP_PIPE,
          useValue: new ValidationPipe({
            whitelist: true,
            forbidNonWhitelisted: true,
            transform: true,
          }),
        },
      ],
    };
  }
}
