import { BullModule } from '@nestjs/bullmq';
import { DynamicModule, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { toRedisConnection } from '@sep/configuration';
import { QUEUE_PREFIX, QueueName } from '@sep/shared-types';
import { LoggerModule } from 'nestjs-pino';
import { AllExceptionsFilter } from '../common/filters/all-exceptions.filter';
import { REDACTED_LOG_PATHS } from '../common/logging/logging.module';
import { API_CONFIG } from '../config/api-config';
import { PrismaModule } from '../infrastructure/prisma/prisma.module';
import { AuditService } from '../modules/audit/audit.service';
import { WebhookEventsService } from '../modules/webhooks/webhook-events.service';
import type { ConnectorCa } from './ca.service';
import { ConnectorIdentityGuard } from './connector-identity.guard';
import { GATEWAY_CONFIG, type GatewayConfig } from './gateway-config';
import { GatewayController } from './gateway.controller';
import { CONNECTOR_CA, GatewayService } from './gateway.service';

/** Connector gateway application (separate process, mTLS listener; ADR-0016). */
@Module({})
export class GatewayModule {
  static register(config: GatewayConfig, ca: ConnectorCa): DynamicModule {
    return {
      module: GatewayModule,
      global: true,
      imports: [
        LoggerModule.forRoot({
          pinoHttp: {
            level: config.LOG_LEVEL,
            base: { service: 'sep-connector-gateway' },
            redact: {
              paths: [...REDACTED_LOG_PATHS, 'req.body', '*.csr', '*.certificate'],
              censor: '[REDACTED]',
            },
            autoLogging: { ignore: (req) => req.url?.endsWith('/health') ?? false },
          },
        }),
        PrismaModule,
        BullModule.forRoot({ connection: toRedisConnection(config), prefix: QUEUE_PREFIX }),
        BullModule.registerQueue({
          name: QueueName.DEPLOYMENT,
          defaultJobOptions: {
            attempts: 5,
            backoff: { type: 'exponential', delay: 5000 },
            removeOnComplete: { age: 7 * 24 * 60 * 60, count: 5000 },
            removeOnFail: { age: 30 * 24 * 60 * 60 },
          },
        }),
        BullModule.registerQueue({
          name: QueueName.WEBHOOK,
          defaultJobOptions: {
            attempts: 8,
            backoff: { type: 'exponential', delay: 5000 },
            removeOnComplete: { age: 24 * 60 * 60, count: 10000 },
            removeOnFail: { age: 14 * 24 * 60 * 60 },
          },
        }),
      ],
      controllers: [GatewayController],
      providers: [
        { provide: GATEWAY_CONFIG, useValue: config },
        // PrismaService reads only DATABASE_URL from the API configuration token.
        { provide: API_CONFIG, useValue: config },
        { provide: CONNECTOR_CA, useValue: ca },
        AuditService,
        WebhookEventsService,
        GatewayService,
        { provide: APP_FILTER, useClass: AllExceptionsFilter },
        { provide: APP_GUARD, useClass: ConnectorIdentityGuard },
      ],
      exports: [API_CONFIG],
    };
  }
}
