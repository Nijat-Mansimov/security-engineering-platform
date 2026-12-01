import { BullModule } from '@nestjs/bullmq';
import { Global, Module } from '@nestjs/common';
import { toRedisConnection } from '@sep/configuration';
import { QUEUE_PREFIX, QueueName } from '@sep/shared-types';
import { API_CONFIG, ApiConfig } from '../../config/api-config';

/**
 * The API is a queue *producer* only. Consumers live in apps/worker.
 * Retention limits keep Redis memory bounded (Redis runs with noeviction).
 */
@Global()
@Module({
  imports: [
    BullModule.forRootAsync({
      inject: [API_CONFIG],
      useFactory: (config: ApiConfig) => ({
        connection: toRedisConnection(config),
        prefix: QUEUE_PREFIX,
      }),
    }),
    BullModule.registerQueue({
      name: QueueName.SYSTEM,
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 1000 },
        removeOnComplete: { age: 60 * 60, count: 1000 },
        removeOnFail: { age: 7 * 24 * 60 * 60 },
      },
    }),
    BullModule.registerQueue({
      name: QueueName.GIT,
      defaultJobOptions: {
        attempts: 6,
        backoff: { type: 'exponential', delay: 2000 },
        removeOnComplete: { age: 24 * 60 * 60, count: 5000 },
        removeOnFail: { age: 14 * 24 * 60 * 60 },
      },
    }),
    BullModule.registerQueue({
      name: QueueName.DETECTION,
      defaultJobOptions: {
        attempts: 8,
        backoff: { type: 'exponential', delay: 3000 },
        removeOnComplete: { age: 24 * 60 * 60, count: 5000 },
        removeOnFail: { age: 14 * 24 * 60 * 60 },
      },
    }),
    BullModule.registerQueue({
      name: QueueName.CONVERSION,
      defaultJobOptions: {
        attempts: 4,
        backoff: { type: 'exponential', delay: 2000 },
        removeOnComplete: { age: 24 * 60 * 60, count: 5000 },
        removeOnFail: { age: 14 * 24 * 60 * 60 },
      },
    }),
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
    BullModule.registerQueue({
      name: QueueName.CONNECTOR,
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 2000 },
        removeOnComplete: { age: 60 * 60, count: 1000 },
        removeOnFail: { age: 7 * 24 * 60 * 60 },
      },
    }),
  ],
  exports: [BullModule],
})
export class QueueModule {}
