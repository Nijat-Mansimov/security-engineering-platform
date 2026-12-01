import type { EnvelopeCipher } from '@sep/crypto';
import {
  GitInstanceKind,
  GitInstanceStatus,
  withDbContext,
  type PrismaClient,
} from '@sep/database';
import { ForgejoClient, type ForgejoAdminCredentials } from './client';

export const SHARED_GIT_INSTANCE_NAME = 'shared';

/**
 * Registers (idempotently) the shared Forgejo instance and returns its id.
 * Only the connection URL is stored; credentials stay in the secret store.
 */
export async function registerSharedInstance(db: PrismaClient, baseUrl: string): Promise<string> {
  const row = await db.gitInstance.upsert({
    where: { name: SHARED_GIT_INSTANCE_NAME },
    create: { name: SHARED_GIT_INSTANCE_NAME, kind: GitInstanceKind.SHARED, baseUrl },
    update: { baseUrl },
    select: { id: true },
  });
  return row.id;
}

/** Tenant-to-instance mapping: dedicated instance if assigned, else the shared one. */
export async function instanceIdForTenant(
  db: PrismaClient,
  tenantId: string,
  sharedInstanceId: string,
): Promise<string> {
  const tenant = await withDbContext(db, { tenantId }, (tx) =>
    tx.tenant.findUnique({ where: { id: tenantId }, select: { gitInstanceId: true } }),
  );
  if (!tenant) throw new Error('tenant not found');
  return tenant.gitInstanceId ?? sharedInstanceId;
}

export class GitInstanceUnavailableError extends Error {
  constructor(readonly instanceId: string) {
    super('Git instance is not available');
    this.name = 'GitInstanceUnavailableError';
  }
}

/** Associated data binding a dedicated instance credential to its row. */
export function gitInstanceCredentialAad(instanceId: string): string {
  return `git_instance_credentials:${instanceId}`;
}

export interface GitInstanceRegistryOptions {
  sharedBaseUrl: string;
  sharedAdmin: ForgejoAdminCredentials;
  cipher: EnvelopeCipher;
  /** Cache lifetime of dedicated-instance clients (credentials re-read afterwards). */
  cacheTtlMs?: number;
}

/**
 * Resolves Forgejo instances to authenticated admin clients (ADR-0019):
 * the shared instance from configuration, dedicated instances from
 * `git_instances` + envelope-encrypted `git_instance_credentials`. Unknown or
 * disabled instances fail closed.
 */
export class GitInstanceRegistry {
  private sharedId: Promise<string> | undefined;
  private sharedClient: ForgejoClient | undefined;
  private readonly dedicated = new Map<string, { at: number; client: ForgejoClient }>();

  constructor(
    private readonly db: PrismaClient,
    private readonly options: GitInstanceRegistryOptions,
  ) {}

  sharedInstanceId(): Promise<string> {
    this.sharedId ??= registerSharedInstance(this.db, this.options.sharedBaseUrl).catch(
      (error: unknown) => {
        this.sharedId = undefined;
        throw error;
      },
    );
    return this.sharedId;
  }

  async client(instanceId: string): Promise<ForgejoClient> {
    if (instanceId === (await this.sharedInstanceId())) {
      this.sharedClient ??= new ForgejoClient(this.options.sharedBaseUrl, this.options.sharedAdmin);
      return this.sharedClient;
    }
    const cached = this.dedicated.get(instanceId);
    if (cached && Date.now() - cached.at < (this.options.cacheTtlMs ?? 60_000))
      return cached.client;
    const instance = await this.db.gitInstance.findUnique({
      where: { id: instanceId },
      include: { credential: true },
    });
    if (!instance || instance.status !== GitInstanceStatus.ACTIVE || !instance.credential) {
      this.dedicated.delete(instanceId);
      throw new GitInstanceUnavailableError(instanceId);
    }
    const secret = await this.options.cipher.decrypt(
      instance.credential.ciphertext,
      gitInstanceCredentialAad(instance.id),
    );
    const client = new ForgejoClient(instance.baseUrl, {
      username: instance.credential.username,
      ...(instance.credential.kind === 'token' ? { token: secret } : { password: secret }),
    });
    this.dedicated.set(instanceId, { at: Date.now(), client });
    return client;
  }

  /** Forgets a cached client (after credential rotation or disabling). */
  invalidate(instanceId: string): void {
    this.dedicated.delete(instanceId);
  }

  async instanceIdForTenant(tenantId: string): Promise<string> {
    return instanceIdForTenant(this.db, tenantId, await this.sharedInstanceId());
  }
}
