import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { AuthorizationModule } from '../authorization/authorization.module';
import { WebhooksModule } from '../webhooks/webhooks.module';
import { DeploymentPolicyController, DeploymentsController } from './deployments.controller';
import { DeploymentsService } from './deployments.service';

/** Deployment and approval workflow (ADR-0015). */
@Module({
  imports: [AuditModule, AuthorizationModule, WebhooksModule],
  controllers: [DeploymentPolicyController, DeploymentsController],
  providers: [DeploymentsService],
})
export class DeploymentsModule {}
