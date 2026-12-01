import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { AesGcmSecretCipher, type SecretCipher } from '@sep/crypto';
import {
  ForgejoApiError,
  ForgejoClient,
  GitInstanceRegistry,
  GitInstanceUnavailableError,
  syncRepositoryAccess,
  type AccessSyncResult,
} from '@sep/forgejo';
import { withDbContext } from '@sep/database';
import {
  DetectionJobName,
  QueueName,
  createJobEnvelope,
  gitPushReceivedJobSchema,
  gitRenameOrganizationJobSchema,
  gitSyncAccessJobSchema,
} from '@sep/shared-types';
import { UnrecoverableError } from 'bullmq';
import type { EnvelopeCipher } from '@sep/crypto';
import { CREDENTIAL_CIPHER } from '../integrations/integration-runtime';
import { WORKER_CONFIG, type WorkerConfig } from '../../config/worker-config';
import { PrismaService } from '../../infrastructure/infrastructure.module';

/** Git hosting jobs; BullMQ-independent for unit testing. */
@Injectable()
export class GitJobHandler {
  private readonly logger = new Logger(GitJobHandler.name);
  private readonly cipher: SecretCipher;
  readonly registry: GitInstanceRegistry;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(WORKER_CONFIG) private readonly config: WorkerConfig,
    @InjectQueue(QueueName.DETECTION) private readonly detectionQueue: Queue,
    @Inject(CREDENTIAL_CIPHER) envelope: EnvelopeCipher,
  ) {
    this.cipher = AesGcmSecretCipher.fromHexKey(config.SECRETS_ENCRYPTION_KEY);
    this.registry = new GitInstanceRegistry(prisma, {
      sharedBaseUrl: config.FORGEJO_URL,
      sharedAdmin: {
        username: config.FORGEJO_ADMIN_USERNAME,
        ...(config.FORGEJO_ADMIN_TOKEN ? { token: config.FORGEJO_ADMIN_TOKEN } : {}),
        ...(config.FORGEJO_ADMIN_PASSWORD ? { password: config.FORGEJO_ADMIN_PASSWORD } : {}),
      },
      cipher: envelope,
    });
  }

  /** Service-account client of the tenant's Git instance (shared or dedicated, ADR-0019). */
  async clientForTenant(tenantId: string): Promise<{ instanceId: string; client: ForgejoClient }> {
    const instanceId = await this.registry.instanceIdForTenant(tenantId);
    try {
      return { instanceId, client: await this.registry.client(instanceId) };
    } catch (error) {
      if (error instanceof GitInstanceUnavailableError)
        throw new UnrecoverableError('Git instance is not available');
      throw error;
    }
  }

  async syncAccess(data: unknown): Promise<AccessSyncResult> {
    const parsed = gitSyncAccessJobSchema.safeParse(data);
    if (!parsed.success) throw new UnrecoverableError('Invalid git.sync-access job envelope');
    const { tenantId, payload } = parsed.data;
    const { instanceId, client } = await this.clientForTenant(tenantId);
    const result = await syncRepositoryAccess(
      { db: this.prisma, client, cipher: this.cipher, instanceId },
      tenantId,
      payload.repositoryId,
    );
    this.logger.log(
      { tenantId, reason: payload.reason, ...result },
      'Repository access synchronised',
    );
    return result;
  }

  /** Pushes to the default branch trigger rule indexing (Phase 3). */
  async pushReceived(data: unknown): Promise<{ indexing: boolean }> {
    const parsed = gitPushReceivedJobSchema.safeParse(data);
    if (!parsed.success) throw new UnrecoverableError('Invalid git.push-received job envelope');
    const { tenantId, payload, correlationId } = parsed.data;
    const repository = await withDbContext(this.prisma, { tenantId }, (tx) =>
      tx.repository.findUnique({
        where: { tenantId_id: { tenantId, id: payload.repositoryId } },
        select: { defaultBranch: true },
      }),
    );
    const isDefaultBranch =
      !!repository && payload.ref === `refs/heads/${repository.defaultBranch}`;
    if (isDefaultBranch) {
      await this.detectionQueue.add(
        DetectionJobName.INDEX_REPOSITORY,
        createJobEnvelope({
          correlationId,
          tenantId,
          payload: { repositoryId: payload.repositoryId, reason: 'push' },
        }),
      );
    }
    this.logger.log(
      { tenantId, repositoryId: payload.repositoryId, ref: payload.ref, indexing: isDefaultBranch },
      'Push received',
    );
    return { indexing: isDefaultBranch };
  }

  /**
   * Renames the Forgejo organization after a platform slug change and points
   * the stored Forgejo owner of every repository at the new name. Idempotent:
   * a retry after a partial run finds Forgejo already renamed.
   */
  async renameOrganization(data: unknown): Promise<{ renamed: boolean }> {
    const parsed = gitRenameOrganizationJobSchema.safeParse(data);
    if (!parsed.success)
      throw new UnrecoverableError('Invalid git.rename-organization job envelope');
    const { tenantId, payload } = parsed.data;
    const { instanceId, client } = await this.clientForTenant(tenantId);
    return withDbContext(this.prisma, { tenantId }, async (tx) => {
      const organization = await tx.organization.findUnique({
        where: { tenantId_id: { tenantId, id: payload.organizationId } },
      });
      // A newer rename superseded this job.
      if (!organization || organization.slug !== payload.newSlug) return { renamed: false };
      const gitOrg = await tx.gitOrganization.findUnique({
        where: {
          tenantId_organizationId_gitInstanceId: {
            tenantId,
            organizationId: organization.id,
            gitInstanceId: instanceId,
          },
        },
      });
      if (!gitOrg) return { renamed: false }; // no Forgejo organization yet: created with the new name later
      if (gitOrg.forgejoName !== payload.newSlug) {
        try {
          await client.renameOrg(gitOrg.forgejoName, payload.newSlug);
        } catch (error) {
          const alreadyRenamed =
            error instanceof ForgejoApiError &&
            error.status === 404 &&
            (await client.getOrg(payload.newSlug)) !== null;
          if (!alreadyRenamed) throw error;
        }
        await tx.gitOrganization.update({
          where: { id: gitOrg.id },
          data: { forgejoName: payload.newSlug },
        });
      }
      await tx.repository.updateMany({
        where: { tenantId, organizationId: organization.id, gitInstanceId: instanceId },
        data: { forgejoOwner: payload.newSlug },
      });
      this.logger.log(
        { tenantId, organizationId: organization.id },
        'Forgejo organization renamed',
      );
      return { renamed: true };
    });
  }
}
