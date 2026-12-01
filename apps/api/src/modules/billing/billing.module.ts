import { Module } from '@nestjs/common';
import { API_CONFIG, type ApiConfig } from '../../config/api-config';
import { AuditModule } from '../audit/audit.module';
import {
  BillingWebhookController,
  PlansController,
  SubscriptionController,
} from './billing.controllers';
import { BILLING_PROVIDER, BillingService, createBillingProvider } from './billing.service';

/** Subscriptions, usage and the payment-provider module (ADR-0017). */
@Module({
  imports: [AuditModule],
  controllers: [PlansController, SubscriptionController, BillingWebhookController],
  providers: [
    BillingService,
    {
      provide: BILLING_PROVIDER,
      inject: [API_CONFIG],
      useFactory: (config: ApiConfig) => createBillingProvider(config),
    },
  ],
  exports: [BillingService],
})
export class BillingModule {}
