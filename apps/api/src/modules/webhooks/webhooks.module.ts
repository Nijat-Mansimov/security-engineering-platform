import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { WebhookEventsService } from './webhook-events.service';
import { WebhooksController } from './webhooks.controller';
import { WebhooksService } from './webhooks.service';

/** Customer webhooks (ADR-0015). */
@Module({
  imports: [AuditModule],
  controllers: [WebhooksController],
  providers: [WebhooksService, WebhookEventsService],
  exports: [WebhookEventsService],
})
export class WebhooksModule {}
