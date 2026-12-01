import { randomUUID } from 'node:crypto';
import { HttpException, Inject, Injectable, Logger } from '@nestjs/common';
import { hashToken } from '@sep/crypto';
import {
  DbRoleScope,
  MemberStatus,
  TenantStatus,
  UserKind,
  isUniqueViolation,
  setDbContext,
  setSecretLookup,
  type DbTransaction,
  type ScimUser,
} from '@sep/database';
import { isEnabled, resolveEntitlements, withinLimit } from '@sep/entitlements';
import { EntitlementKey, SystemRoleKey } from '@sep/shared-types';
import { DomainEventBus } from '../../common/events/domain-events';
import { API_CONFIG, type ApiConfig } from '../../config/api-config';
import { DatabaseService } from '../../infrastructure/database/database.service';
import { AuditAction } from '../audit/audit.service';
import { countSeats } from '../entitlements/usage-counts';
import { normalizeHandle, withRandomSuffix, isReservedHandle } from '../identity/handles';
import {
  EnterpriseIdentityService,
  SCIM_TOKEN_PREFIX,
  idpCall,
} from './enterprise-identity.service';
import { IDENTITY_PROVIDER_ADMIN, type IdentityProviderAdmin } from './idp-admin.adapter';

export const SCIM_SCHEMA_USER = 'urn:ietf:params:scim:schemas:core:2.0:User';
export const SCIM_SCHEMA_GROUP = 'urn:ietf:params:scim:schemas:core:2.0:Group';
export const SCIM_SCHEMA_LIST = 'urn:ietf:params:scim:api:messages:2.0:ListResponse';
export const SCIM_SCHEMA_ERROR = 'urn:ietf:params:scim:api:messages:2.0:Error';
export const SCIM_SCHEMA_PATCH = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';

/** RFC 7644 error. */
export class ScimError extends HttpException {
  constructor(status: number, detail: string, scimType?: string) {
    super(
      {
        schemas: [SCIM_SCHEMA_ERROR],
        status: String(status),
        detail,
        ...(scimType ? { scimType } : {}),
      },
      status,
    );
  }
}

export interface ScimContext {
  tenantId: string;
  alias: string;
  organizationId: string;
  tokenId: string;
}

interface ScimUserInput {
  userName: string;
  externalId: string | null;
  givenName: string | null;
  familyName: string | null;
  email: string | null;
  active: boolean;
}

const SCIM_TOKEN_RE = /^sep_scim_[A-Za-z0-9_-]{43}$/;
const USERNAME_RE = /^[A-Za-z0-9._@+-]{1,255}$/;

function str(value: unknown, max: number): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= max ? value : null;
}

export function parseUser(body: unknown): ScimUserInput {
  const b = (body ?? {}) as Record<string, unknown>;
  const userName = str(b.userName, 255);
  if (!userName || !USERNAME_RE.test(userName))
    throw new ScimError(
      400,
      'userName is required and must be a simple identifier',
      'invalidValue',
    );
  const name = (b.name ?? {}) as Record<string, unknown>;
  const emails = Array.isArray(b.emails) ? (b.emails as Array<Record<string, unknown>>) : [];
  const primary = emails.find((e) => e.primary === true) ?? emails[0];
  const email = primary ? str(primary.value, 320) : null;
  if (email && !/^[^@\s]+@[^@\s]+$/.test(email))
    throw new ScimError(400, 'invalid email', 'invalidValue');
  return {
    userName: userName.toLowerCase(),
    externalId: str(b.externalId, 255),
    givenName: str(name.givenName, 100),
    familyName: str(name.familyName, 100),
    email: email?.toLowerCase() ?? null,
    active: b.active === undefined ? true : b.active === true,
  };
}

/**
 * SCIM 2.0 provisioning (RFC 7643/7644, ADR-0018): Users map to IdP users
 * linked to the tenant's SSO alias + platform users + tenant membership;
 * Groups map to teams of the tenant's default organization.
 */
@Injectable()
export class ScimService {
  private readonly logger = new Logger(ScimService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly identity: EnterpriseIdentityService,
    private readonly events: DomainEventBus,
    @Inject(IDENTITY_PROVIDER_ADMIN) private readonly idp: IdentityProviderAdmin,
    @Inject(API_CONFIG) private readonly config: ApiConfig,
  ) {}

  /** Bearer SCIM token → tenant context (SELECT-only hash lookup, then tenant RLS). */
  async authenticate(authorization: string | undefined): Promise<ScimContext> {
    const token = /^Bearer (\S+)$/.exec(authorization ?? '')?.[1];
    if (!token || !token.startsWith(SCIM_TOKEN_PREFIX) || !SCIM_TOKEN_RE.test(token))
      throw new ScimError(401, 'Invalid SCIM token');
    const tokenHash = hashToken(token);
    const ctx = await this.db.context({ tenantId: null, userId: null }, async (tx) => {
      await setSecretLookup(tx, { scimTokenHash: tokenHash });
      const row = await tx.scimToken.findUnique({ where: { tokenHash } });
      if (!row || row.revokedAt || (row.expiresAt && row.expiresAt.getTime() <= Date.now()))
        return null;
      await setDbContext(tx, { tenantId: row.tenantId, userId: null });
      const tenant = await tx.tenant.findUnique({
        where: { id: row.tenantId },
        select: { status: true },
      });
      const sso = await tx.tenantSsoConnection.findUnique({ where: { tenantId: row.tenantId } });
      const organization = await tx.organization.findFirst({
        where: { tenantId: row.tenantId },
        orderBy: { createdAt: 'asc' },
        select: { id: true },
      });
      const { values } = await resolveEntitlements(tx, row.tenantId);
      if (
        !tenant ||
        tenant.status !== TenantStatus.ACTIVE ||
        !sso ||
        !organization ||
        !isEnabled(values, EntitlementKey.IDENTITY_SCIM)
      )
        return null;
      if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > 5 * 60_000) {
        await tx.scimToken.update({
          where: { tenantId_id: { tenantId: row.tenantId, id: row.id } },
          data: { lastUsedAt: new Date() },
        });
      }
      return {
        tenantId: row.tenantId,
        alias: sso.alias,
        organizationId: organization.id,
        tokenId: row.id,
      };
    });
    if (!ctx) throw new ScimError(401, 'Invalid SCIM token');
    return ctx;
  }

  // ------------------------------------------------------------------ Users

  async listUsers(ctx: ScimContext, filter: string | undefined, startIndex: number, count: number) {
    let userName: string | null = null;
    if (filter) {
      const match = /^userName eq "([^"]{1,255})"$/i.exec(filter.trim());
      if (!match?.[1])
        throw new ScimError(400, 'Only filter=userName eq "…" is supported', 'invalidFilter');
      userName = match[1].toLowerCase();
    }
    return this.db.tenant(ctx.tenantId, null, async (tx) => {
      const where = { tenantId: ctx.tenantId, ...(userName ? { scimUserName: userName } : {}) };
      const total = await tx.scimUser.count({ where });
      const rows = await tx.scimUser.findMany({
        where,
        orderBy: { createdAt: 'asc' },
        skip: Math.max(0, startIndex - 1),
        take: count,
      });
      return {
        schemas: [SCIM_SCHEMA_LIST],
        totalResults: total,
        startIndex,
        itemsPerPage: rows.length,
        Resources: rows.map((r) => this.userResource(r)),
      };
    });
  }

  async getUser(ctx: ScimContext, id: string) {
    return this.db.tenant(ctx.tenantId, null, async (tx) =>
      this.userResource(await this.findUser(tx, ctx, id)),
    );
  }

  async createUser(ctx: ScimContext, body: unknown) {
    const input = parseUser(body);
    const exists = await this.db.tenant(ctx.tenantId, null, (tx) =>
      tx.scimUser.findUnique({
        where: { tenantId_scimUserName: { tenantId: ctx.tenantId, scimUserName: input.userName } },
      }),
    );
    if (exists) throw new ScimError(409, 'User already exists', 'uniqueness');
    await this.assertSeat(ctx, input.active);

    // 1. IdP account linked to the tenant's SAML broker alias.
    let idpUserId: string;
    const found = await idpCall(() => this.idp.findUser(input.userName));
    if (found) {
      if (!found.federatedAliases.includes(ctx.alias)) {
        throw new ScimError(
          409,
          'An account with this userName already exists and is not managed by this directory',
          'uniqueness',
        );
      }
      idpUserId = found.id;
      await idpCall(() =>
        this.idp.updateUser(found.id, {
          email: input.email,
          firstName: input.givenName,
          lastName: input.familyName,
          enabled: input.active,
        }),
      );
    } else {
      idpUserId = await idpCall(() =>
        this.idp.createUser({
          username: input.userName,
          email: input.email,
          firstName: input.givenName,
          lastName: input.familyName,
          enabled: input.active,
        }),
      );
      await idpCall(() =>
        this.idp.linkFederatedIdentity(
          idpUserId,
          ctx.alias,
          input.externalId ?? input.userName,
          input.userName,
        ),
      );
    }

    // 2. Platform user + membership.
    const resource = await this.db.tenant(ctx.tenantId, null, async (tx) => {
      const userId = await this.ensurePlatformUser(tx, idpUserId, input);
      const member = await tx.tenantMember.findUnique({
        where: { tenantId_userId: { tenantId: ctx.tenantId, userId } },
      });
      if (!member) {
        await tx.tenantMember.create({
          data: {
            tenantId: ctx.tenantId,
            userId,
            status: input.active ? MemberStatus.ACTIVE : MemberStatus.SUSPENDED,
          },
        });
        await tx.memberRole.create({
          data: {
            tenantId: ctx.tenantId,
            roleKey: SystemRoleKey.ORGANIZATION_MEMBER,
            scope: DbRoleScope.ORGANIZATION,
            userId,
            organizationId: ctx.organizationId,
            principalKey: userId,
            scopeKey: ctx.organizationId,
          },
        });
      }
      const row = await tx.scimUser.create({
        data: {
          tenantId: ctx.tenantId,
          userId,
          scimUserName: input.userName,
          externalId: input.externalId,
          idpUserId,
          active: input.active,
          attributes: {
            givenName: input.givenName,
            familyName: input.familyName,
            email: input.email,
          },
        },
      });
      await this.audit(tx, ctx, AuditAction.SCIM_USER_PROVISIONED, userId, {
        userName: input.userName,
        active: input.active,
      });
      return this.userResource(row);
    });
    this.accessChanged(ctx.tenantId, 'scim.user_provisioned');
    return resource;
  }

  async replaceUser(ctx: ScimContext, id: string, body: unknown) {
    const input = parseUser(body);
    return this.applyUser(ctx, id, input);
  }

  async patchUser(ctx: ScimContext, id: string, body: unknown) {
    const b = (body ?? {}) as { schemas?: unknown; Operations?: unknown };
    if (!Array.isArray(b.Operations))
      throw new ScimError(400, 'PatchOp with Operations is required', 'invalidSyntax');
    const current = await this.db.tenant(ctx.tenantId, null, (tx) => this.findUser(tx, ctx, id));
    const attrs = current.attributes as {
      givenName?: string | null;
      familyName?: string | null;
      email?: string | null;
    };
    const next: ScimUserInput = {
      userName: current.scimUserName,
      externalId: current.externalId,
      givenName: attrs.givenName ?? null,
      familyName: attrs.familyName ?? null,
      email: attrs.email ?? null,
      active: current.active,
    };
    for (const op of b.Operations as Array<{ op?: string; path?: string; value?: unknown }>) {
      if (!op || !['replace', 'add'].includes(String(op.op).toLowerCase()))
        throw new ScimError(400, 'Only add/replace operations are supported', 'invalidSyntax');
      const values: Record<string, unknown> = op.path
        ? { [op.path]: op.value }
        : ((op.value ?? {}) as Record<string, unknown>);
      for (const [path, value] of Object.entries(values)) {
        switch (path) {
          case 'active':
            next.active = value === true || value === 'True' || value === 'true';
            break;
          case 'name.givenName':
            next.givenName = str(value, 100);
            break;
          case 'name.familyName':
            next.familyName = str(value, 100);
            break;
          case 'externalId':
            next.externalId = str(value, 255);
            break;
          case 'emails':
            next.email = Array.isArray(value)
              ? (str((value[0] as { value?: unknown })?.value, 320)?.toLowerCase() ?? null)
              : null;
            break;
          default:
            throw new ScimError(400, `Unsupported attribute ${path}`, 'invalidPath');
        }
      }
    }
    return this.applyUser(ctx, id, next);
  }

  async deleteUser(ctx: ScimContext, id: string) {
    const row = await this.db.tenant(ctx.tenantId, null, async (tx) => {
      const user = await this.findUser(tx, ctx, id);
      await tx.tenantMember.delete({
        where: { tenantId_userId: { tenantId: ctx.tenantId, userId: user.userId } },
      });
      await tx.scimUser.delete({
        where: { tenantId_userId: { tenantId: ctx.tenantId, userId: user.userId } },
      });
      await this.audit(tx, ctx, AuditAction.SCIM_USER_DEPROVISIONED, user.userId, {
        userName: user.scimUserName,
      });
      return user;
    });
    await this.identity.revokeSessions(row.userId, null, ctx.tenantId, null);
    await this.disableIdpUserIfUnused(row.userId, row.idpUserId);
    this.accessChanged(ctx.tenantId, 'scim.user_deprovisioned');
  }

  private async applyUser(ctx: ScimContext, id: string, input: ScimUserInput) {
    const current = await this.db.tenant(ctx.tenantId, null, (tx) => this.findUser(tx, ctx, id));
    if (input.userName !== current.scimUserName)
      throw new ScimError(400, 'userName cannot be changed', 'mutability');
    if (input.active && !current.active) await this.assertSeat(ctx, true);
    await idpCall(() =>
      this.idp.updateUser(current.idpUserId, {
        email: input.email,
        firstName: input.givenName,
        lastName: input.familyName,
        ...(input.active ? { enabled: true } : {}),
      }),
    );
    const resource = await this.db.tenant(ctx.tenantId, null, async (tx) => {
      await tx.tenantMember.update({
        where: { tenantId_userId: { tenantId: ctx.tenantId, userId: current.userId } },
        data: { status: input.active ? MemberStatus.ACTIVE : MemberStatus.SUSPENDED },
      });
      const row = await tx.scimUser.update({
        where: { tenantId_userId: { tenantId: ctx.tenantId, userId: current.userId } },
        data: {
          externalId: input.externalId,
          active: input.active,
          attributes: {
            givenName: input.givenName,
            familyName: input.familyName,
            email: input.email,
          },
        },
      });
      await tx.user.update({
        where: { id: current.userId },
        data: {
          email: input.email,
          displayName: [input.givenName, input.familyName].filter(Boolean).join(' ') || null,
        },
      });
      await this.audit(tx, ctx, AuditAction.SCIM_USER_UPDATED, current.userId, {
        active: input.active,
      });
      return this.userResource(row);
    });
    if (current.active && !input.active) {
      await this.identity.revokeSessions(current.userId, null, ctx.tenantId, null);
      await this.disableIdpUserIfUnused(current.userId, current.idpUserId);
    }
    this.accessChanged(ctx.tenantId, 'scim.user_updated');
    return resource;
  }

  /** Disables the IdP account only when no other tenant still has the user as an active member. */
  private async disableIdpUserIfUnused(userId: string, idpUserId: string) {
    const memberships = await this.db.user(userId, (tx) =>
      tx.tenantMember.count({ where: { userId, status: MemberStatus.ACTIVE } }),
    );
    if (memberships === 0) {
      await idpCall(() => this.idp.updateUser(idpUserId, { enabled: false })).catch(
        (error: unknown) =>
          this.logger.warn({ reason: (error as Error).message }, 'could not disable IdP user'),
      );
    }
  }

  private async assertSeat(ctx: ScimContext, active: boolean) {
    if (!active) return;
    await this.db.tenant(ctx.tenantId, null, async (tx) => {
      const { values } = await resolveEntitlements(tx, ctx.tenantId);
      if (!withinLimit(values, EntitlementKey.SEATS_MAX, await countSeats(tx, ctx.tenantId))) {
        throw new ScimError(403, 'The seat limit of the subscription is reached');
      }
    });
  }

  private async ensurePlatformUser(
    tx: DbTransaction,
    idpUserId: string,
    input: ScimUserInput,
  ): Promise<string> {
    const link = await tx.externalIdentity.findUnique({
      where: { issuer_subject: { issuer: this.config.OIDC_ISSUER, subject: idpUserId } },
      select: { userId: true },
    });
    if (link) return link.userId;
    const local = input.userName.split('@')[0] ?? input.userName;
    let base = normalizeHandle(local) ?? 'user';
    if (isReservedHandle(base)) base = withRandomSuffix('user');
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const username = attempt === 0 ? base : withRandomSuffix(base);
      const taken = await tx.user.findUnique({ where: { username }, select: { id: true } });
      const slugTaken = await tx.$queryRaw<
        { id: string | null }[]
      >`SELECT app_tenant_id_by_slug(${username}) AS id`;
      if (taken || slugTaken[0]?.id) continue;
      try {
        const user = await tx.user.create({
          data: {
            username,
            email: input.email,
            displayName: [input.givenName, input.familyName].filter(Boolean).join(' ') || null,
            kind: UserKind.HUMAN,
            externalIdentities: { create: { issuer: this.config.OIDC_ISSUER, subject: idpUserId } },
          },
        });
        return user.id;
      } catch (error) {
        if (isUniqueViolation(error)) continue;
        throw error;
      }
    }
    throw new ScimError(409, 'Could not allocate a username', 'uniqueness');
  }

  private async findUser(tx: DbTransaction, ctx: ScimContext, id: string): Promise<ScimUser> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new ScimError(404, 'User not found');
    const row = await tx.scimUser.findUnique({
      where: { tenantId_userId: { tenantId: ctx.tenantId, userId: id } },
    });
    if (!row) throw new ScimError(404, 'User not found');
    return row;
  }

  userResource(row: ScimUser) {
    const attrs = row.attributes as {
      givenName?: string | null;
      familyName?: string | null;
      email?: string | null;
    };
    return {
      schemas: [SCIM_SCHEMA_USER],
      id: row.userId,
      externalId: row.externalId ?? undefined,
      userName: row.scimUserName,
      name: { givenName: attrs.givenName ?? undefined, familyName: attrs.familyName ?? undefined },
      emails: attrs.email ? [{ value: attrs.email, primary: true }] : [],
      active: row.active,
      meta: {
        resourceType: 'User',
        created: row.createdAt.toISOString(),
        lastModified: row.updatedAt.toISOString(),
        location: `/api/v1/scim/v2/Users/${row.userId}`,
      },
    };
  }

  // ------------------------------------------------------------------ Groups

  async listGroups(ctx: ScimContext, filter: string | undefined) {
    let displayName: string | null = null;
    if (filter) {
      const match = /^displayName eq "([^"]{1,255})"$/i.exec(filter.trim());
      if (!match?.[1])
        throw new ScimError(400, 'Only filter=displayName eq "…" is supported', 'invalidFilter');
      displayName = match[1];
    }
    return this.db.tenant(ctx.tenantId, null, async (tx) => {
      const rows = await tx.scimGroup.findMany({
        where: { tenantId: ctx.tenantId, ...(displayName ? { displayName } : {}) },
        orderBy: { createdAt: 'asc' },
        take: 200,
      });
      const resources = [];
      for (const row of rows) resources.push(await this.groupResource(tx, ctx, row.teamId));
      return {
        schemas: [SCIM_SCHEMA_LIST],
        totalResults: resources.length,
        startIndex: 1,
        itemsPerPage: resources.length,
        Resources: resources,
      };
    });
  }

  getGroup(ctx: ScimContext, id: string) {
    return this.db.tenant(ctx.tenantId, null, (tx) => this.groupResource(tx, ctx, id));
  }

  async createGroup(ctx: ScimContext, body: unknown) {
    const b = (body ?? {}) as { displayName?: unknown; externalId?: unknown; members?: unknown };
    const displayName = str(b.displayName, 100);
    if (!displayName) throw new ScimError(400, 'displayName is required', 'invalidValue');
    const members = this.memberIds(b.members);
    const resource = await this.db.tenant(ctx.tenantId, null, async (tx) => {
      if (
        await tx.scimGroup.findUnique({
          where: { tenantId_displayName: { tenantId: ctx.tenantId, displayName } },
        })
      ) {
        throw new ScimError(409, 'Group already exists', 'uniqueness');
      }
      const base = normalizeHandle(displayName) ?? 'group';
      const team = await tx.team.create({
        data: {
          tenantId: ctx.tenantId,
          organizationId: ctx.organizationId,
          slug: withRandomSuffix(base),
          name: displayName,
          description: 'Managed by SCIM',
        },
      });
      await tx.scimGroup.create({
        data: {
          tenantId: ctx.tenantId,
          teamId: team.id,
          displayName,
          externalId: str(b.externalId, 255),
        },
      });
      await this.setMembers(tx, ctx, team.id, members);
      await this.audit(tx, ctx, AuditAction.SCIM_GROUP_CHANGED, team.id, {
        displayName,
        members: members.length,
      });
      return this.groupResource(tx, ctx, team.id);
    });
    this.accessChanged(ctx.tenantId, 'scim.group_changed');
    return resource;
  }

  async patchGroup(ctx: ScimContext, id: string, body: unknown) {
    const b = (body ?? {}) as { Operations?: unknown };
    if (!Array.isArray(b.Operations))
      throw new ScimError(400, 'PatchOp with Operations is required', 'invalidSyntax');
    const resource = await this.db.tenant(ctx.tenantId, null, async (tx) => {
      await this.groupResource(tx, ctx, id);
      for (const op of b.Operations as Array<{ op?: string; path?: string; value?: unknown }>) {
        const kind = String(op.op).toLowerCase();
        if (op.path === 'members' || (op.path === undefined && kind !== 'remove')) {
          const values =
            op.path === 'members' ? op.value : (op.value as { members?: unknown })?.members;
          const ids = this.memberIds(values);
          if (kind === 'add')
            for (const userId of ids) await this.addTeamMember(tx, ctx, id, userId);
          else if (kind === 'replace') await this.setMembers(tx, ctx, id, ids);
          else if (kind === 'remove')
            await tx.teamMember.deleteMany({
              where: { tenantId: ctx.tenantId, teamId: id, userId: { in: ids } },
            });
          else throw new ScimError(400, 'Unsupported operation', 'invalidSyntax');
        } else if (kind === 'remove' && typeof op.path === 'string') {
          const match = /^members\[value eq "([0-9a-f-]{36})"\]$/i.exec(op.path);
          if (!match?.[1]) throw new ScimError(400, 'Unsupported path', 'invalidPath');
          await tx.teamMember.deleteMany({
            where: { tenantId: ctx.tenantId, teamId: id, userId: match[1] },
          });
        } else if (op.path === 'displayName' && typeof op.value === 'string') {
          await tx.team.update({
            where: { tenantId_id: { tenantId: ctx.tenantId, id } },
            data: { name: op.value.slice(0, 100) },
          });
          await tx.scimGroup.update({
            where: { tenantId_teamId: { tenantId: ctx.tenantId, teamId: id } },
            data: { displayName: op.value.slice(0, 255) },
          });
        } else {
          throw new ScimError(400, 'Unsupported operation', 'invalidSyntax');
        }
      }
      await this.audit(tx, ctx, AuditAction.SCIM_GROUP_CHANGED, id, {
        operations: (b.Operations as unknown[]).length,
      });
      return this.groupResource(tx, ctx, id);
    });
    this.accessChanged(ctx.tenantId, 'scim.group_changed');
    return resource;
  }

  async deleteGroup(ctx: ScimContext, id: string) {
    await this.db.tenant(ctx.tenantId, null, async (tx) => {
      await this.groupResource(tx, ctx, id);
      await tx.team.delete({ where: { tenantId_id: { tenantId: ctx.tenantId, id } } });
      await this.audit(tx, ctx, AuditAction.SCIM_GROUP_CHANGED, id, { deleted: true });
    });
    this.accessChanged(ctx.tenantId, 'scim.group_changed');
  }

  private memberIds(value: unknown): string[] {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value) || value.length > 1000)
      throw new ScimError(400, 'members must be an array', 'invalidValue');
    return value.map((m) => {
      const id = (m as { value?: unknown })?.value;
      if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id))
        throw new ScimError(400, 'invalid member', 'invalidValue');
      return id;
    });
  }

  private async setMembers(tx: DbTransaction, ctx: ScimContext, teamId: string, userIds: string[]) {
    await tx.teamMember.deleteMany({
      where: { tenantId: ctx.tenantId, teamId, userId: { notIn: userIds } },
    });
    for (const userId of userIds) await this.addTeamMember(tx, ctx, teamId, userId);
  }

  private async addTeamMember(tx: DbTransaction, ctx: ScimContext, teamId: string, userId: string) {
    const scimUser = await tx.scimUser.findUnique({
      where: { tenantId_userId: { tenantId: ctx.tenantId, userId } },
    });
    if (!scimUser)
      throw new ScimError(400, `Member ${userId} is not a provisioned user`, 'invalidValue');
    await tx.teamMember.upsert({
      where: { tenantId_teamId_userId: { tenantId: ctx.tenantId, teamId, userId } },
      create: { tenantId: ctx.tenantId, teamId, userId },
      update: {},
    });
  }

  private async groupResource(tx: DbTransaction, ctx: ScimContext, teamId: string) {
    if (!/^[0-9a-f-]{36}$/i.test(teamId)) throw new ScimError(404, 'Group not found');
    const group = await tx.scimGroup.findUnique({
      where: { tenantId_teamId: { tenantId: ctx.tenantId, teamId } },
    });
    if (!group) throw new ScimError(404, 'Group not found');
    const members = await tx.teamMember.findMany({
      where: { tenantId: ctx.tenantId, teamId },
      select: { userId: true },
    });
    return {
      schemas: [SCIM_SCHEMA_GROUP],
      id: teamId,
      externalId: group.externalId ?? undefined,
      displayName: group.displayName,
      members: members.map((m) => ({ value: m.userId })),
      meta: {
        resourceType: 'Group',
        created: group.createdAt.toISOString(),
        lastModified: group.updatedAt.toISOString(),
        location: `/api/v1/scim/v2/Groups/${teamId}`,
      },
    };
  }

  private audit(
    tx: DbTransaction,
    ctx: ScimContext,
    action: AuditAction,
    targetId: string,
    metadata: Record<string, string | number | boolean | null>,
  ) {
    return tx.auditLog.createMany({
      data: {
        tenantId: ctx.tenantId,
        actorUserId: null,
        action,
        targetType: 'scim',
        targetId,
        requestId: randomUUID(),
        metadata: { ...metadata, scimTokenId: ctx.tokenId },
      },
    });
  }

  private accessChanged(tenantId: string, reason: string) {
    this.events.publish({
      type: 'tenant.access_changed',
      tenantId,
      reason,
      correlationId: randomUUID(),
    });
  }
}
