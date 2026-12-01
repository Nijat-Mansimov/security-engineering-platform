import { Global, Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { ApiKeyAuthenticator } from './api-keys.service';
import { ServiceAccountsController } from './service-accounts.controller';
import { ServiceAccountsService } from './service-accounts.service';

/** Service accounts and API keys (ADR-0018). The authenticator is global for the guard. */
@Global()
@Module({
  imports: [AuditModule],
  controllers: [ServiceAccountsController],
  providers: [ServiceAccountsService, ApiKeyAuthenticator],
  exports: [ApiKeyAuthenticator],
})
export class ServiceAccountsModule {}
