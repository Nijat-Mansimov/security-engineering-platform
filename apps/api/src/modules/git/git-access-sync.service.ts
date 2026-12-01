import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import type { SecretCipher } from '@sep/crypto';
import { syncRepositoryAccess } from '@sep/forgejo';
import { createJobEnvelope, GitJobName, QueueName, type GitSyncAccessJob } from '@sep/shared-types';
import type { Queue } from 'bullmq';
import { DomainEventBus } from '../../common/events/domain-events';
import { DatabaseService } from '../../infrastructure/database/database.service';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { GitInfrastructureService, SECRET_CIPHER } from './git-infrastructure.service';

/**
 * Keeps Forgejo collaborators in line with platform RBAC (ADR-0012).
 * Membership/role changes enqueue a durable `git.sync-access` job for the
 * whole tenant (processed by the worker). Repository creation syncs inline so
 * the creator can push immediately, falling back to a job on failure.
 */
@Injectable()
export class GitAccessSyncService implements OnModuleInit {
  private readonly logger = new Logger(GitAccessSyncService.name);

  constructor(
    @InjectQueue(QueueName.GIT) private readonly queue: Queue,
    private readonly events: DomainEventBus,
    private readonly git: GitInfrastructureService,
    private readonly db: DatabaseService,
    private readonly prisma: PrismaService,
    @Inject(SECRET_CIPHER) private readonly cipher: SecretCipher,
  ) {}

  onModuleInit(): void {
    this.events.subscribe('tenant.access_changed', (event) =>
      this.enqueue(event.tenantId, undefined, event.reason, event.correlationId),
    );
    // The platform slug is already authoritative for routing (the gateway maps
    // owner_slug -> forgejo_owner); renaming the Forgejo organization is a
    // durable background job so SSH paths follow.
    this.events.subscribe('organization.renamed', async (event) => {
      await this.queue.add(
        GitJobName.RENAME_ORGANIZATION,
        createJobEnvelope({
          correlationId: event.correlationId,
          tenantId: event.tenantId,
          payload: { organizationId: event.organizationId, newSlug: event.newSlug },
        }),
      );
    });
  }

  async enqueue(
    tenantId: string,
    repositoryId: string | undefined,
    reason: string,
    correlationId: string,
  ) {
    const envelope: GitSyncAccessJob = createJobEnvelope({
      correlationId,
      tenantId,
      payload: { ...(repositoryId ? { repositoryId } : {}), reason },
    }) as GitSyncAccessJob;
    await this.queue.add(GitJobName.SYNC_ACCESS, envelope);
  }

  async syncNow(tenantId: string, repositoryId: string, correlationId: string): Promise<void> {
    try {
      const instance = await this.db.tenant(tenantId, null, (tx) =>
        this.git.instanceForTenant(tx, tenantId),
      );
      await syncRepositoryAccess(
        { db: this.prisma, client: instance.client, cipher: this.cipher, instanceId: instance.id },
        tenantId,
        repositoryId,
      );
    } catch (error) {
      this.logger.warn(
        { repositoryId, reason: error instanceof Error ? error.message : 'unknown' },
        'Inline access sync failed — scheduling a job',
      );
      await this.enqueue(tenantId, repositoryId, 'inline-sync-retry', correlationId);
    }
  }
}
