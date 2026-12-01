import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { IntegrationProvidersController, IntegrationsController } from './integrations.controller';
import { IntegrationsService } from './integrations.service';

/** Integration registry and organization integrations (ADR-0015). */
@Module({
  imports: [AuditModule],
  controllers: [IntegrationProvidersController, IntegrationsController],
  providers: [IntegrationsService],
})
export class IntegrationsModule {}
