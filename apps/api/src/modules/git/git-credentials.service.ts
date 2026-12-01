import { createHash } from 'node:crypto';
import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { generateToken, hashToken } from '@sep/crypto';
import { UserStatus, isUniqueViolation } from '@sep/database';
import { ForgejoApiError } from '@sep/forgejo';
import { ErrorCode } from '@sep/shared-types';
import type { RequestMeta } from '../../common/auth/principal';
import { DatabaseService } from '../../infrastructure/database/database.service';
import { type AuditAction, AuditService } from '../audit/audit.service';
import { notAllowed } from '../tenancy/tenancy-rules';
import type {
  CreatedGitTokenDto,
  CreateGitTokenDto,
  CreateSshKeyDto,
  GitTokenDto,
  SshKeyDto,
} from './dto/git.dto';
import { toHttpError } from './forgejo-errors';
import { GitInfrastructureService } from './git-infrastructure.service';

export const GIT_TOKEN_PREFIX = 'sep_git_';
const MAX_ACTIVE_TOKENS = 50;
const MAX_SSH_KEYS = 50;
const LAST_USED_WRITE_INTERVAL_MS = 5 * 60_000;

const SSH_KEY_PATTERN =
  /^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp256|ecdsa-sha2-nistp384|ecdsa-sha2-nistp521|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com) ([A-Za-z0-9+/]+={0,2})(?: [^\r\n]*)?$/;

export interface ParsedSshKey {
  type: string;
  normalized: string;
  fingerprint: string;
}

/** Validates an OpenSSH public key and computes its SHA256 fingerprint. */
export function parseSshPublicKey(raw: string): ParsedSshKey {
  const match = SSH_KEY_PATTERN.exec(raw.trim());
  if (!match)
    throw new UnprocessableEntityException({
      code: ErrorCode.UNPROCESSABLE,
      message: 'Invalid SSH public key',
    });
  const [, type, b64] = match as unknown as [string, string, string];
  const blob = Buffer.from(b64, 'base64');
  // The blob starts with the length-prefixed key type; it must match the declared type.
  const declaredLength = blob.length >= 4 ? blob.readUInt32BE(0) : -1;
  if (
    declaredLength !== type.length ||
    blob.subarray(4, 4 + declaredLength).toString('ascii') !== type
  ) {
    throw new UnprocessableEntityException({
      code: ErrorCode.UNPROCESSABLE,
      message: 'Invalid SSH public key',
    });
  }
  const fingerprint = `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')}`;
  return { type, normalized: `${type} ${b64}`, fingerprint };
}

export interface GitTokenPrincipal {
  userId: string;
  tokenId: string;
  scopes: string[];
}

@Injectable()
export class GitCredentialsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly git: GitInfrastructureService,
    private readonly audit: AuditService,
  ) {}

  // ------------------------------------------------------------ git tokens

  async createToken(
    userId: string,
    dto: CreateGitTokenDto,
    meta: RequestMeta,
  ): Promise<CreatedGitTokenDto> {
    const active = await this.db.global.gitAccessToken.count({
      where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
    });
    if (active >= MAX_ACTIVE_TOKENS) throw notAllowed('Too many active tokens');
    const generated = generateToken(GIT_TOKEN_PREFIX);
    const expiresAt = new Date(Date.now() + (dto.expiresInDays ?? 90) * 86_400_000);
    const row = await this.db.global.gitAccessToken.create({
      data: {
        userId,
        name: dto.name,
        tokenHash: generated.hash,
        displayPrefix: generated.displayPrefix,
        scopes: dto.scopes,
        expiresAt,
      },
    });
    await this.recordUserEvent(
      userId,
      'git_token.created',
      row.id,
      { scopes: dto.scopes.join(',') },
      meta,
    );
    return { ...this.toTokenDto(row), token: generated.token };
  }

  async listTokens(userId: string): Promise<GitTokenDto[]> {
    const rows = await this.db.global.gitAccessToken.findMany({
      where: { userId, revokedAt: null },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((r) => this.toTokenDto(r));
  }

  async revokeToken(userId: string, tokenId: string, meta: RequestMeta): Promise<void> {
    const result = await this.db.global.gitAccessToken.updateMany({
      where: { id: tokenId, userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (result.count === 0) throw new NotFoundException();
    await this.recordUserEvent(userId, 'git_token.revoked', tokenId, {}, meta);
  }

  /** Validates a git token presented to the gateway. Returns null for any invalid token. */
  async authenticate(token: string): Promise<GitTokenPrincipal | null> {
    if (!token.startsWith(GIT_TOKEN_PREFIX) || token.length > 128) return null;
    const row = await this.db.global.gitAccessToken.findUnique({
      where: { tokenHash: hashToken(token) },
      include: { user: { select: { status: true } } },
    });
    if (
      !row ||
      row.revokedAt ||
      row.expiresAt <= new Date() ||
      row.user.status !== UserStatus.ACTIVE
    )
      return null;
    if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > LAST_USED_WRITE_INTERVAL_MS) {
      await this.db.global.gitAccessToken
        .update({ where: { id: row.id }, data: { lastUsedAt: new Date() } })
        .catch(() => undefined);
    }
    return { userId: row.userId, tokenId: row.id, scopes: row.scopes };
  }

  private toTokenDto(row: {
    id: string;
    name: string;
    displayPrefix: string;
    scopes: string[];
    expiresAt: Date;
    lastUsedAt: Date | null;
    createdAt: Date;
  }): GitTokenDto {
    return {
      id: row.id,
      name: row.name,
      displayPrefix: row.displayPrefix,
      scopes: row.scopes,
      expiresAt: row.expiresAt.toISOString(),
      lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
    };
  }

  // ---------------------------------------------------------------- SSH keys

  async addSshKey(userId: string, dto: CreateSshKeyDto, meta: RequestMeta): Promise<SshKeyDto> {
    const key = parseSshPublicKey(dto.publicKey);
    if ((await this.db.global.userSshKey.count({ where: { userId } })) >= MAX_SSH_KEYS) {
      throw notAllowed('Too many SSH keys');
    }
    if (await this.db.global.userSshKey.findUnique({ where: { fingerprint: key.fingerprint } })) {
      throw new ConflictException('This SSH key is already registered');
    }
    const instance = await this.git.instance(await this.git.sharedId());
    const credentials = await this.git.credentials(userId, instance);
    let forgejoKey;
    try {
      forgejoKey = await instance.client.addUserKey(
        credentials.forgejoUsername,
        dto.title,
        key.normalized,
      );
    } catch (error) {
      if (error instanceof ForgejoApiError && error.status === 422) {
        throw new UnprocessableEntityException({
          code: ErrorCode.UNPROCESSABLE,
          message: 'SSH key rejected (unsupported type, too short, or already in use)',
        });
      }
      throw toHttpError(error);
    }
    try {
      const row = await this.db.global.userSshKey.create({
        data: {
          userId,
          title: dto.title,
          fingerprint: key.fingerprint,
          publicKey: key.normalized,
          gitInstanceId: instance.id,
          forgejoKeyId: forgejoKey.id,
        },
      });
      await this.recordUserEvent(
        userId,
        'ssh_key.added',
        row.id,
        { fingerprint: key.fingerprint },
        meta,
      );
      return {
        id: row.id,
        title: row.title,
        fingerprint: row.fingerprint,
        createdAt: row.createdAt.toISOString(),
      };
    } catch (error) {
      await instance.client
        .deleteUserKey(credentials.forgejoUsername, forgejoKey.id)
        .catch(() => undefined);
      if (isUniqueViolation(error))
        throw new ConflictException('This SSH key is already registered');
      throw error;
    }
  }

  async listSshKeys(userId: string): Promise<SshKeyDto[]> {
    const rows = await this.db.global.userSshKey.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      fingerprint: r.fingerprint,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  async removeSshKey(userId: string, keyId: string, meta: RequestMeta): Promise<void> {
    const row = await this.db.global.userSshKey.findFirst({ where: { id: keyId, userId } });
    if (!row) throw new NotFoundException();
    const instance = await this.git.instance(row.gitInstanceId);
    const credentials = await this.git.credentials(userId, instance);
    try {
      await instance.client.deleteUserKey(credentials.forgejoUsername, row.forgejoKeyId);
    } catch (error) {
      throw toHttpError(error);
    }
    await this.db.global.userSshKey.delete({ where: { id: row.id } });
    await this.recordUserEvent(
      userId,
      'ssh_key.removed',
      row.id,
      { fingerprint: row.fingerprint },
      meta,
    );
  }

  /** User-level security events are platform audit records (tenant_id NULL). */
  private recordUserEvent(
    userId: string,
    action: string,
    targetId: string,
    metadata: Record<string, string>,
    meta: RequestMeta,
  ) {
    return this.db.context({ userId }, (tx) =>
      this.audit.record(
        tx,
        {
          tenantId: null,
          actorUserId: userId,
          action: action as AuditAction,
          targetType: 'credential',
          targetId,
          metadata,
        },
        meta,
      ),
    );
  }
}
