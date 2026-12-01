import { BullModule } from '@nestjs/bullmq';
import { DynamicModule, Module } from '@nestjs/common';
import { toRedisConnection } from '@sep/configuration';
import { QUEUE_PREFIX, QueueName } from '@sep/shared-types';
import { WORKER_CONFIG, WorkerConfig, WorkerConfigModule } from './config/worker-config';
import { HealthController } from './health/health.controller';
import { InfrastructureModule } from './infrastructure/infrastructure.module';
import { SystemJobHandler } from './jobs/system/system-job.handler';
import { SystemProcessor } from './jobs/system/system.processor';
import { GitJobHandler } from './jobs/git/git-job.handler';
import { GitProcessor } from './jobs/git/git.processor';
import { DetectionProcessor } from './jobs/detection/detection.processor';
import { RuleIndexer } from './jobs/detection/rule-indexer';
import { ConversionProcessor } from './jobs/conversion/conversion.processor';
import { ConversionRunner } from './jobs/conversion/conversion-runner';
import { converterClientProvider } from './jobs/conversion/converter-client';
import { ConnectorMonitor } from './jobs/connectors/connector-monitor';
import { ConnectorProcessor } from './jobs/connectors/connector.processor';
import { DeploymentRunner } from './jobs/deployments/deployment-runner';
import { DeploymentProcessor } from './jobs/deployments/deployment.processor';
import {
  IntegrationRuntime,
  WebhookEmitter,
  integrationRuntimeProviders,
} from './jobs/integrations/integration-runtime';
import { WebhookDeliverer } from './jobs/webhooks/webhook-deliverer';
import { WebhookProcessor } from './jobs/webhooks/webhook.processor';
import { CommercialMaintenance } from './jobs/commercial/commercial-maintenance';
import { CommercialProcessor } from './jobs/commercial/commercial.processor';
import { WorkerMetricsService } from './infrastructure/job-telemetry';

@Module({})
export class WorkerModule {
  static register(config: WorkerConfig): DynamicModule {
    return {
      module: WorkerModule,
      imports: [
        WorkerConfigModule.forRoot(config),
        InfrastructureModule,
        BullModule.forRootAsync({
          inject: [WORKER_CONFIG],
          useFactory: (cfg: WorkerConfig) => ({
            connection: toRedisConnection(cfg),
            prefix: QUEUE_PREFIX,
          }),
        }),
        BullModule.registerQueue(
          { name: QueueName.SYSTEM },
          { name: QueueName.GIT },
          {
            name: QueueName.DETECTION,
            defaultJobOptions: {
              attempts: 8,
              backoff: { type: 'exponential', delay: 3000 },
              removeOnComplete: { age: 24 * 60 * 60, count: 5000 },
              removeOnFail: { age: 14 * 24 * 60 * 60 },
            },
          },
          { name: QueueName.CONVERSION },
          {
            name: QueueName.DEPLOYMENT,
            defaultJobOptions: {
              attempts: 5,
              backoff: { type: 'exponential', delay: 5000 },
              removeOnComplete: { age: 7 * 24 * 60 * 60, count: 5000 },
              removeOnFail: { age: 30 * 24 * 60 * 60 },
            },
          },
          {
            name: QueueName.WEBHOOK,
            defaultJobOptions: {
              attempts: 8,
              backoff: { type: 'exponential', delay: 5000 },
              removeOnComplete: { age: 24 * 60 * 60, count: 10000 },
              removeOnFail: { age: 14 * 24 * 60 * 60 },
            },
          },
          { name: QueueName.CONNECTOR },
          { name: QueueName.COMMERCIAL },
        ),
      ],
      controllers: [HealthController],
      providers: [
        SystemJobHandler,
        SystemProcessor,
        GitJobHandler,
        GitProcessor,
        RuleIndexer,
        DetectionProcessor,
        converterClientProvider,
        ConversionRunner,
        ConversionProcessor,
        ...integrationRuntimeProviders,
        IntegrationRuntime,
        WebhookEmitter,
        DeploymentRunner,
        DeploymentProcessor,
        WebhookDeliverer,
        WebhookProcessor,
        ConnectorMonitor,
        ConnectorProcessor,
        CommercialMaintenance,
        CommercialProcessor,
        WorkerMetricsService,
      ],
    };
  }
}
