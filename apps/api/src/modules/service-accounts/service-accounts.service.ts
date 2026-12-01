import { randomBytes } from 'node:crypto';
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { generateToken } from '@sep/crypto';
import {
  Prisma,
  ServiceAccountStatus,
  UserKind,
  type ApiKey,
  type DbTransaction,
  type ServiceAccount,
} from '@sep/database';
import { EntitlementKey, ErrorCode } from '@sep/shared-types';
import type {
  AuthenticatedPrincipal,
  AuthorizationContext,
  RequestMeta,
} from '../../common/auth/principal';
import { DatabaseService } from '../../infrastructure/database/database.service';
import { AuditAction, AuditService } from '../audit/audit.service';
import { EntitlementService } from '../entitlements/entitlement.service';
import { countActiveServiceAccounts } from '../entitlements/usage-counts';
import { API_KEY_PREFIX } from './api-keys.service';
import type {
  CreateApiKeyDto,
  CreateServiceAccountDto,
  RotateApiKeyDto,
  UpdateServiceAccountDto,
} from './dto';

type AccountRow = ServiceAccount & { member: { user: { username: string } } };

/** Service accounts and their API keys (ADR-0018). */
@Injectable()
export class ServiceAccountsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly entitlements: EntitlementService,
  ) {}

  list(authz: AuthorizationContext, userId: string) {
    return this.db.tenant(authz.tenantId, userId, async (tx) => {
      const rows = await tx.serviceAccount.findMany({
        where: { tenantId: authz.tenantId },
        include: { member: { select: { user: { select: { username: true } } } } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: 200,
      });
      return { items: rows.map(accountView) };
    });
  }

  get(authz: AuthorizationContext, userId: string, id: string) {
    return this.db.tenant(authz.tenantId, userId, async (tx) =>
      accountView(await this.find(tx, authz, id)),
    );
  }

  async create(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    dto: CreateServiceAccountDto,
    meta: RequestMeta,
  ) {
    try {
      return await this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
        await this.entitlements.assertWithinLimitInTx(
          tx,
          authz.tenantId,
          EntitlementKey.SERVICE_ACCOUNTS,
          await countActiveServiceAccounts(tx, authz.tenantId),
        );
        const user = await tx.user.create({
          data: {
            username: `svc-${randomBytes(8).toString('hex')}`,
            displayName: dto.name,
            kind: UserKind.SERVICE_ACCOUNT,
          },
        });
        await tx.tenantMember.create({ data: { tenantId: authz.tenantId, userId: user.id } });
        const account = await tx.serviceAccount.create({
          data: {
            tenantId: authz.tenantId,
            userId: user.id,
            name: dto.name,
            description: dto.description ?? null,
            createdByUserId: actor.userId,
          },
          include: { member: { select: { user: { select: { username: true } } } } },
        });
        await this.audit.record(
          tx,
          {
            tenantId: authz.tenantId,
            actorUserId: actor.userId,
            action: AuditAction.SERVICE_ACCOUNT_CREATED,
            targetType: 'service_account',
            targetId: account.id,
            metadata: { userId: user.id, name: dto.name },
          },
          meta,
        );
        return accountView(account);
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException({
          code: ErrorCode.CONFLICT,
          message: 'A service account with this name already exists',
        });
      }
      throw error;
    }
  }

  update(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    id: string,
    dto: UpdateServiceAccountDto,
    meta: RequestMeta,
  ) {
    return this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
      const current = await this.find(tx, authz, id);
      if (
        dto.status === ServiceAccountStatus.ACTIVE &&
        current.status !== ServiceAccountStatus.ACTIVE
      ) {
        await this.entitlements.assertWithinLimitInTx(
          tx,
          authz.tenantId,
          EntitlementKey.SERVICE_ACCOUNTS,
          await countActiveServiceAccounts(tx, authz.tenantId),
        );
      }
      await tx.serviceAccount.update({
        where: { tenantId_id: { tenantId: authz.tenantId, id } },
        data: {
          ...(dto.description !== undefined ? { description: dto.description } : {}),
          ...(dto.status ? { status: dto.status } : {}),
        },
      });
      await this.audit.record(
        tx,
        {
          tenantId: authz.tenantId,
          actorUserId: actor.userId,
          action: AuditAction.SERVICE_ACCOUNT_UPDATED,
          targetType: 'service_account',
          targetId: id,
          metadata: { fields: Object.keys(dto), ...(dto.status ? { status: dto.status } : {}) },
        },
        meta,
      );
      return accountView(await this.find(tx, authz, id));
    });
  }

  async remove(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    id: string,
    meta: RequestMeta,
  ) {
    await this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
      const account = await this.find(tx, authz, id);
      // Deleting the user cascades to membership, role assignments, the account and its keys.
      await tx.user.delete({ where: { id: account.userId } });
      await this.audit.record(
        tx,
        {
          tenantId: authz.tenantId,
          actorUserId: actor.userId,
          action: AuditAction.SERVICE_ACCOUNT_DELETED,
          targetType: 'service_account',
          targetId: id,
          metadata: { userId: account.userId },
        },
        meta,
      );
    });
  }

  listKeys(authz: AuthorizationContext, userId: string, id: string) {
    return this.db.tenant(authz.tenantId, userId, async (tx) => {
      await this.find(tx, authz, id);
      const keys = await tx.apiKey.findMany({
        where: { tenantId: authz.tenantId, serviceAccountId: id },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      return { items: keys.map(keyView) };
    });
  }

  createKey(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    id: string,
    dto: CreateApiKeyDto,
    meta: RequestMeta,
  ) {
    return this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
      await this.find(tx, authz, id);
      await this.entitlements.assertFeatureInTx(
        tx,
        authz.tenantId,
        EntitlementKey.SERVICE_ACCOUNTS,
      );
      const expiresAt = dto.expiresInDays
        ? new Date(Date.now() + dto.expiresInDays * 86_400_000)
        : null;
      const { key, token } = await this.insertKey(
        tx,
        authz.tenantId,
        id,
        dto.name,
        expiresAt,
        null,
        actor.userId,
      );
      await this.audit.record(
        tx,
        {
          tenantId: authz.tenantId,
          actorUserId: actor.userId,
          action: AuditAction.API_KEY_CREATED,
          targetType: 'api_key',
          targetId: key.id,
          metadata: {
            serviceAccountId: id,
            displayPrefix: key.displayPrefix,
            expiresAt: expiresAt?.toISOString() ?? null,
          },
        },
        meta,
      );
      return { ...keyView(key), key: token };
    });
  }

  /** New key with the same name; the old one keeps working for the grace period only. */
  rotateKey(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    id: string,
    keyId: string,
    dto: RotateApiKeyDto,
    meta: RequestMeta,
  ) {
    return this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
      await this.find(tx, authz, id);
      const old = await tx.apiKey.findFirst({
        where: { tenantId: authz.tenantId, serviceAccountId: id, id: keyId },
      });
      if (!old) throw new NotFoundException();
      if (old.revokedAt || (old.expiresAt && old.expiresAt.getTime() <= Date.now())) {
        throw new ConflictException({
          code: ErrorCode.CONFLICT,
          message: 'The key is no longer valid; create a new key',
        });
      }
      const grace = new Date(Date.now() + (dto.graceHours ?? 24) * 3600_000);
      const oldExpiry = old.expiresAt && old.expiresAt < grace ? old.expiresAt : grace;
      await tx.apiKey.update({
        where: { tenantId_id: { tenantId: authz.tenantId, id: keyId } },
        data: { expiresAt: oldExpiry },
      });
      const { key, token } = await this.insertKey(
        tx,
        authz.tenantId,
        id,
        old.name,
        old.expiresAt && old.expiresAt > grace ? old.expiresAt : null,
        old.id,
        actor.userId,
      );
      await this.audit.record(
        tx,
        {
          tenantId: authz.tenantId,
          actorUserId: actor.userId,
          action: AuditAction.API_KEY_ROTATED,
          targetType: 'api_key',
          targetId: key.id,
          metadata: {
            serviceAccountId: id,
            rotatedFrom: keyId,
            oldKeyExpiresAt: oldExpiry.toISOString(),
          },
        },
        meta,
      );
      return { ...keyView(key), key: token, previous: keyView({ ...old, expiresAt: oldExpiry }) };
    });
  }

  revokeKey(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    id: string,
    keyId: string,
    meta: RequestMeta,
  ) {
    return this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
      await this.find(tx, authz, id);
      const key = await tx.apiKey.findFirst({
        where: { tenantId: authz.tenantId, serviceAccountId: id, id: keyId },
      });
      if (!key) throw new NotFoundException();
      const updated = key.revokedAt
        ? key
        : await tx.apiKey.update({
            where: { tenantId_id: { tenantId: authz.tenantId, id: keyId } },
            data: { revokedAt: new Date() },
          });
      await this.audit.record(
        tx,
        {
          tenantId: authz.tenantId,
          actorUserId: actor.userId,
          action: AuditAction.API_KEY_REVOKED,
          targetType: 'api_key',
          targetId: keyId,
        },
        meta,
      );
      return keyView(updated);
    });
  }

  private async insertKey(
    tx: DbTransaction,
    tenantId: string,
    serviceAccountId: string,
    name: string,
    expiresAt: Date | null,
    rotatedFromId: string | null,
    createdByUserId: string,
  ): Promise<{ key: ApiKey; token: string }> {
    const generated = generateToken(API_KEY_PREFIX);
    const key = await tx.apiKey.create({
      data: {
        tenantId,
        serviceAccountId,
        name,
        keyHash: generated.hash,
        displayPrefix: generated.displayPrefix,
        expiresAt,
        rotatedFromId,
        createdByUserId,
      },
    });
    return { key, token: generated.token };
  }

  private async find(
    tx: DbTransaction,
    authz: AuthorizationContext,
    id: string,
  ): Promise<AccountRow> {
    const row = await tx.serviceAccount.findFirst({
      where: { tenantId: authz.tenantId, id },
      include: { member: { select: { user: { select: { username: true } } } } },
    });
    if (!row) throw new NotFoundException();
    return row;
  }
}

function accountView(row: AccountRow) {
  return {
    id: row.id,
    userId: row.userId,
    username: row.member.user.username,
    name: row.name,
    description: row.description,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function keyView(row: ApiKey) {
  const now = Date.now();
  return {
    id: row.id,
    name: row.name,
    displayPrefix: row.displayPrefix,
    status: row.revokedAt
      ? 'REVOKED'
      : row.expiresAt && row.expiresAt.getTime() <= now
        ? 'EXPIRED'
        : 'ACTIVE',
    expiresAt: row.expiresAt?.toISOString() ?? null,
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
    rotatedFromId: row.rotatedFromId,
    createdAt: row.createdAt.toISOString(),
  };
}
