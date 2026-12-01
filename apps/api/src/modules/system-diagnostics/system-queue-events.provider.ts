import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import { toRedisConnection } from '@sep/configuration';
import { QUEUE_PREFIX, QueueName } from '@sep/shared-types';
import { QueueEvents } from 'bullmq';
import { API_CONFIG, ApiConfig } from '../../config/api-config';

/** Owns the QueueEvents subscription used to await job completion. */
@Injectable()
export class SystemQueueEvents implements OnModuleDestroy {
  readonly events: QueueEvents;

  constructor(@Inject(API_CONFIG) config: ApiConfig) {
    this.events = new QueueEvents(QueueName.SYSTEM, {
      connection: toRedisConnection(config),
      prefix: QUEUE_PREFIX,
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.events.close();
  }
}
