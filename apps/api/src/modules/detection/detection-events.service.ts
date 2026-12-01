import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, OnModuleInit } from '@nestjs/common';
import { DetectionJobName, QueueName, createJobEnvelope } from '@sep/shared-types';
import type { Queue } from 'bullmq';
import { DomainEventBus } from '../../common/events/domain-events';
import { DatabaseService } from '../../infrastructure/database/database.service';

/**
 * Keeps the rule index in step with repository lifecycle events. All work is
 * done by durable worker jobs.
 */
@Injectable()
export class DetectionEventsService implements OnModuleInit {
  constructor(
    @InjectQueue(QueueName.DETECTION) private readonly queue: Queue,
    private readonly events: DomainEventBus,
    private readonly db: DatabaseService,
  ) {}

  onModuleInit(): void {
    this.events.subscribe('repository.created', (e) =>
      this.enqueue(
        DetectionJobName.INDEX_REPOSITORY,
        e.tenantId,
        e.repositoryId,
        'created',
        e.correlationId,
      ),
    );
    // Rename, visibility change, transfer: re-index (content may move) and refresh documents.
    this.events.subscribe('repository.changed', async (e) => {
      await this.enqueue(
        DetectionJobName.INDEX_REPOSITORY,
        e.tenantId,
        e.repositoryId,
        'changed',
        e.correlationId,
      );
      await this.enqueue(
        DetectionJobName.SYNC_REPOSITORY_SEARCH,
        e.tenantId,
        e.repositoryId,
        'changed',
        e.correlationId,
      );
    });
    this.events.subscribe('repository.deleted', (e) =>
      this.enqueue(
        DetectionJobName.DELETE_REPOSITORY_SEARCH,
        e.tenantId,
        e.repositoryId,
        'deleted',
        e.correlationId,
      ),
    );
    this.events.subscribe('organization.renamed', async (e) => {
      const repositories = await this.db.tenant(e.tenantId, null, (tx) =>
        tx.repository.findMany({
          where: { tenantId: e.tenantId, organizationId: e.organizationId },
          select: { id: true },
        }),
      );
      for (const r of repositories) {
        await this.enqueue(
          DetectionJobName.SYNC_REPOSITORY_SEARCH,
          e.tenantId,
          r.id,
          'organization-renamed',
          e.correlationId,
        );
      }
    });
  }

  async enqueue(
    name: string,
    tenantId: string,
    repositoryId: string,
    reason: string,
    correlationId: string,
  ): Promise<void> {
    await this.queue.add(
      name,
      createJobEnvelope({ correlationId, tenantId, payload: { repositoryId, reason } }),
    );
  }
}
