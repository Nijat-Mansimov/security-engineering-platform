import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { deriveSecret, type EnvelopeCipher, type SecretCipher } from '@sep/crypto';
import type { DbTransaction, GitOrganization, Repository } from '@sep/database';
import {
  ForgejoClient,
  GitInstanceRegistry,
  GitInstanceUnavailableError,
  ensureGitUserCredentials,
  type ForgejoAuth,
  type GitUserCredentials,
} from '@sep/forgejo';
import { ErrorCode } from '@sep/shared-types';
import { API_CONFIG, type ApiConfig } from '../../config/api-config';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { CREDENTIAL_CIPHER } from '../../infrastructure/integrations/integrations-infra.module';
import { forgejoCall } from './forgejo-errors';

export const SECRET_CIPHER = Symbol('SECRET_CIPHER');

export interface GitInstanceHandle {
  id: string;
  client: ForgejoClient;
}

/** Events Forgejo reports to the platform through organization webhooks. */
const WEBHOOK_EVENTS = ['push'];

/**
 * Entry point to Git hosting (ADR-0012): tenant-to-instance resolution, the
 * per-instance admin client, per-user Forgejo credentials and Forgejo
 * organization provisioning.
 */
@Injectable()
export class GitInfrastructureService {
  readonly registry: GitInstanceRegistry;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(API_CONFIG) private readonly config: ApiConfig,
    @Inject(SECRET_CIPHER) private readonly cipher: SecretCipher,
    @Inject(CREDENTIAL_CIPHER) envelope: EnvelopeCipher,
  ) {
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

  /** Lazily registers the shared instance (first use, not at startup). */
  sharedId(): Promise<string> {
    return this.registry.sharedInstanceId();
  }

  /** Shared or dedicated instance (ADR-0019); unknown/disabled instances fail closed. */
  async instance(instanceId: string): Promise<GitInstanceHandle> {
    try {
      return { id: instanceId, client: await this.registry.client(instanceId) };
    } catch (error) {
      if (error instanceof GitInstanceUnavailableError) {
        throw new HttpException(
          { code: ErrorCode.GIT_BACKEND_UNAVAILABLE, message: 'Git instance is not configured' },
          HttpStatus.SERVICE_UNAVAILABLE,
        );
      }
      throw error;
    }
  }

  async instanceForTenant(tx: DbTransaction, tenantId: string): Promise<GitInstanceHandle> {
    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { gitInstanceId: true },
    });
    return this.instance(tenant.gitInstanceId ?? (await this.sharedId()));
  }

  credentials(userId: string, instance: GitInstanceHandle): Promise<GitUserCredentials> {
    return forgejoCall(() =>
      ensureGitUserCredentials(this.prisma, instance.client, this.cipher, instance.id, userId),
    );
  }

  async userAuth(userId: string, instance: GitInstanceHandle): Promise<ForgejoAuth> {
    return { kind: 'user', token: (await this.credentials(userId, instance)).token };
  }

  /** Per-tenant webhook secret: a leaked secret cannot forge events for other tenants. */
  webhookSecret(tenantId: string): string {
    return deriveSecret(this.config.FORGEJO_WEBHOOK_SECRET, `forgejo-webhook:tenant:${tenantId}`);
  }

  /** Forgejo organization for a platform organization, created on first use. */
  async ensureForgejoOrganization(
    tx: DbTransaction,
    tenantId: string,
    organization: { id: string; slug: string },
    instance: GitInstanceHandle,
  ): Promise<GitOrganization> {
    const existing = await tx.gitOrganization.findUnique({
      where: {
        tenantId_organizationId_gitInstanceId: {
          tenantId,
          organizationId: organization.id,
          gitInstanceId: instance.id,
        },
      },
    });
    if (existing) return existing;

    return forgejoCall(async () => {
      const forgejoOrg =
        (await instance.client.getOrg(organization.slug)) ??
        (await instance.client.createOrg(organization.slug));
      const hook = await instance.client.createOrgHook(
        organization.slug,
        `${this.config.PLATFORM_INTERNAL_URL.replace(/\/$/, '')}/api/v1/internal/git/webhooks/forgejo/${tenantId}`,
        this.webhookSecret(tenantId),
        WEBHOOK_EVENTS,
      );
      return tx.gitOrganization.create({
        data: {
          tenantId,
          organizationId: organization.id,
          gitInstanceId: instance.id,
          forgejoOrgId: forgejoOrg.id,
          forgejoName: organization.slug,
          webhookId: hook.id,
        },
      });
    });
  }

  cloneUrls(repository: Pick<Repository, 'ownerSlug' | 'name' | 'forgejoOwner' | 'forgejoName'>) {
    return {
      https: `${this.config.GIT_HTTP_PUBLIC_URL.replace(/\/$/, '')}/${repository.ownerSlug}/${repository.name}.git`,
      ssh: `ssh://git@${this.config.GIT_SSH_HOST}:${this.config.GIT_SSH_PORT}/${repository.forgejoOwner}/${repository.forgejoName}.git`,
    };
  }
}
