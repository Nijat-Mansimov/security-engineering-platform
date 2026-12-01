import { X509Certificate } from 'node:crypto';
import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { generateToken } from '@sep/crypto';
import { SsoConnectionStatus, type DbTransaction, type TenantSsoConnection } from '@sep/database';
import { EntitlementKey, ErrorCode } from '@sep/shared-types';
import type {
  AuthenticatedPrincipal,
  AuthorizationContext,
  RequestMeta,
} from '../../common/auth/principal';
import { TenantPolicyGuard } from '../../common/auth/tenant-policy.guard';
import { API_CONFIG, type ApiConfig } from '../../config/api-config';
import { DatabaseService } from '../../infrastructure/database/database.service';
import { AuditAction, AuditService } from '../audit/audit.service';
import { EntitlementService } from '../entitlements/entitlement.service';
import type { CreateScimTokenDto, UpdateSecurityPolicyDto, UpsertSsoConnectionDto } from './dto';
import {
  IDENTITY_PROVIDER_ADMIN,
  IdpAdminRequestError,
  IdpAdminUnavailableError,
  type IdentityProviderAdmin,
} from './idp-admin.adapter';

export const SCIM_TOKEN_PREFIX = 'sep_scim_';

export function ssoAlias(tenantId: string): string {
  return `sso-${tenantId.replace(/-/g, '').slice(0, 16)}`;
}

/** Maps IdP admin failures to API errors without leaking IdP details. */
export async function idpCall<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof IdpAdminUnavailableError) {
      throw new ServiceUnavailableException({
        code: ErrorCode.SERVICE_UNAVAILABLE,
        message: error.message,
      });
    }
    if (error instanceof IdpAdminRequestError) {
      if (error.status === 409)
        throw new ConflictException({
          code: ErrorCode.CONFLICT,
          message: 'The identity provider reports a conflict',
        });
      throw new ServiceUnavailableException({
        code: ErrorCode.IDENTITY_PROVIDER_ERROR,
        message: 'The identity provider rejected the request',
      });
    }
    throw error;
  }
}

/** SSO connections, authentication policy, SCIM tokens and sessions (ADR-0018). */
@Injectable()
export class EnterpriseIdentityService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly entitlements: EntitlementService,
    private readonly policies: TenantPolicyGuard,
    @Inject(IDENTITY_PROVIDER_ADMIN) private readonly idp: IdentityProviderAdmin,
    @Inject(API_CONFIG) private readonly config: ApiConfig,
  ) {}

  // ------------------------------------------------------------------ SSO

  getSso(authz: AuthorizationContext, userId: string) {
    return this.db.tenant(authz.tenantId, userId, async (tx) => {
      const row = await tx.tenantSsoConnection.findUnique({ where: { tenantId: authz.tenantId } });
      if (!row)
        throw new NotFoundException({ code: ErrorCode.NOT_FOUND, message: 'No SSO connection' });
      return this.ssoView(row);
    });
  }

  async upsertSso(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    dto: UpsertSsoConnectionDto,
    meta: RequestMeta,
  ) {
    let certificate: X509Certificate;
    try {
      certificate = new X509Certificate(dto.signingCertificate);
    } catch {
      throw new UnprocessableEntityException({
        code: ErrorCode.VALIDATION_FAILED,
        message: 'signingCertificate is not a valid PEM certificate',
      });
    }
    if (new Date(certificate.validTo).getTime() <= Date.now()) {
      throw new UnprocessableEntityException({
        code: ErrorCode.VALIDATION_FAILED,
        message: 'signingCertificate has expired',
      });
    }
    const alias = ssoAlias(authz.tenantId);
    const enforced = dto.enforced ?? false;
    const ownerBypass = dto.ownerBypass ?? true;
    // Lockout protection: whoever enforces SSO without owner bypass must be signed in through it.
    if (enforced && !ownerBypass && actor.session?.identityProvider !== alias) {
      throw new UnprocessableEntityException({
        code: ErrorCode.OPERATION_NOT_ALLOWED,
        message: 'Sign in through the SSO connection before enforcing it without owner bypass',
      });
    }
    const row = await this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
      await this.entitlements.assertFeatureInTx(tx, authz.tenantId, EntitlementKey.SSO_ENTERPRISE);
      const existing = await tx.tenantSsoConnection.findUnique({
        where: { tenantId: authz.tenantId },
      });
      const data = {
        protocol: 'SAML',
        displayName: dto.displayName,
        idpEntityId: dto.idpEntityId,
        ssoUrl: dto.ssoUrl,
        signingCertificate: certificate.toString(),
        nameIdFormat: dto.nameIdFormat ?? 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
        allowedDomains: dto.allowedDomains ?? [],
        enforced,
        ownerBypass,
        status: SsoConnectionStatus.ACTIVE,
      };
      const saved = existing
        ? await tx.tenantSsoConnection.update({
            where: { tenantId: authz.tenantId },
            data: { ...data, version: { increment: 1 } },
          })
        : await tx.tenantSsoConnection.create({
            data: { ...data, tenantId: authz.tenantId, alias, createdByUserId: actor.userId },
          });
      // Configure the broker inside the transaction: an IdP failure rolls the change back.
      await idpCall(() =>
        this.idp.upsertSamlProvider({
          alias,
          displayName: saved.displayName,
          idpEntityId: saved.idpEntityId,
          ssoUrl: saved.ssoUrl,
          signingCertificate: saved.signingCertificate,
          nameIdFormat: saved.nameIdFormat,
          enabled: true,
        }),
      );
      await this.audit.record(
        tx,
        {
          tenantId: authz.tenantId,
          actorUserId: actor.userId,
          action: existing
            ? AuditAction.SSO_CONNECTION_UPDATED
            : AuditAction.SSO_CONNECTION_CREATED,
          targetType: 'sso_connection',
          targetId: saved.id,
          metadata: { alias, enforced, ownerBypass, idpEntityId: saved.idpEntityId },
        },
        meta,
      );
      return saved;
    });
    this.policies.invalidate(authz.tenantId);
    return this.ssoView(row);
  }

  async deleteSso(authz: AuthorizationContext, actor: AuthenticatedPrincipal, meta: RequestMeta) {
    await this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
      const row = await tx.tenantSsoConnection.findUnique({ where: { tenantId: authz.tenantId } });
      if (!row) throw new NotFoundException();
      const scimUsers = await tx.scimUser.count({ where: { tenantId: authz.tenantId } });
      if (scimUsers > 0) {
        throw new ConflictException({
          code: ErrorCode.CONFLICT,
          message: 'SCIM-provisioned users depend on this connection; deprovision them first',
        });
      }
      await tx.tenantSsoConnection.delete({ where: { tenantId: authz.tenantId } });
      await idpCall(() => this.idp.deleteProvider(row.alias));
      await this.audit.record(
        tx,
        {
          tenantId: authz.tenantId,
          actorUserId: actor.userId,
          action: AuditAction.SSO_CONNECTION_DELETED,
          targetType: 'sso_connection',
          targetId: row.id,
        },
        meta,
      );
    });
    this.policies.invalidate(authz.tenantId);
  }

  private ssoView(row: TenantSsoConnection) {
    let serviceProvider: { acsUrl: string; spEntityId: string; metadataUrl: string } | null = null;
    try {
      serviceProvider = this.idp.serviceProviderEndpoints(row.alias);
    } catch {
      serviceProvider = null;
    }
    return {
      id: row.id,
      protocol: row.protocol,
      alias: row.alias,
      displayName: row.displayName,
      idpEntityId: row.idpEntityId,
      ssoUrl: row.ssoUrl,
      nameIdFormat: row.nameIdFormat,
      allowedDomains: row.allowedDomains,
      enforced: row.enforced,
      ownerBypass: row.ownerBypass,
      status: row.status,
      version: row.version,
      serviceProvider,
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  // ------------------------------------------------------------------ security policy

  getSecurityPolicy(authz: AuthorizationContext, userId: string) {
    return this.db.tenant(authz.tenantId, userId, async (tx) => {
      const row = await tx.tenantSecurityPolicy.findUnique({ where: { tenantId: authz.tenantId } });
      return {
        requireMfa: row?.requireMfa ?? false,
        acceptedAcr: row?.acceptedAcr ?? [],
        version: row?.version ?? 0,
      };
    });
  }

  async updateSecurityPolicy(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    dto: UpdateSecurityPolicyDto,
    meta: RequestMeta,
  ) {
    const acceptedAcr = dto.acceptedAcr ?? [];
    if (dto.requireMfa && !this.policies.mfaSatisfied(actor.session, acceptedAcr)) {
      throw new UnprocessableEntityException({
        code: ErrorCode.OPERATION_NOT_ALLOWED,
        message: 'Sign in with multi-factor authentication before requiring it',
      });
    }
    const row = await this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
      if (dto.requireMfa)
        await this.entitlements.assertFeatureInTx(
          tx,
          authz.tenantId,
          EntitlementKey.MFA_ENFORCEMENT,
        );
      const saved = await tx.tenantSecurityPolicy.upsert({
        where: { tenantId: authz.tenantId },
        create: {
          tenantId: authz.tenantId,
          requireMfa: dto.requireMfa,
          acceptedAcr,
          updatedByUserId: actor.userId,
        },
        update: {
          requireMfa: dto.requireMfa,
          acceptedAcr,
          updatedByUserId: actor.userId,
          version: { increment: 1 },
        },
      });
      await this.audit.record(
        tx,
        {
          tenantId: authz.tenantId,
          actorUserId: actor.userId,
          action: AuditAction.SECURITY_POLICY_UPDATED,
          targetType: 'tenant',
          targetId: authz.tenantId,
          metadata: { requireMfa: dto.requireMfa, acceptedAcr },
        },
        meta,
      );
      return saved;
    });
    this.policies.invalidate(authz.tenantId);
    return { requireMfa: row.requireMfa, acceptedAcr: row.acceptedAcr, version: row.version };
  }

  // ------------------------------------------------------------------ SCIM tokens

  listScimTokens(authz: AuthorizationContext, userId: string) {
    return this.db.tenant(authz.tenantId, userId, async (tx) => {
      const rows = await tx.scimToken.findMany({
        where: { tenantId: authz.tenantId },
        orderBy: { createdAt: 'asc' },
      });
      return { items: rows.map(scimTokenView) };
    });
  }

  createScimToken(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    dto: CreateScimTokenDto,
    meta: RequestMeta,
  ) {
    return this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
      await this.entitlements.assertFeatureInTx(tx, authz.tenantId, EntitlementKey.IDENTITY_SCIM);
      await this.requireSso(tx, authz.tenantId);
      const generated = generateToken(SCIM_TOKEN_PREFIX);
      const row = await tx.scimToken.create({
        data: {
          tenantId: authz.tenantId,
          name: dto.name,
          tokenHash: generated.hash,
          displayPrefix: generated.displayPrefix,
          expiresAt: dto.expiresInDays
            ? new Date(Date.now() + dto.expiresInDays * 86_400_000)
            : null,
          createdByUserId: actor.userId,
        },
      });
      await this.audit.record(
        tx,
        {
          tenantId: authz.tenantId,
          actorUserId: actor.userId,
          action: AuditAction.SCIM_TOKEN_CREATED,
          targetType: 'scim_token',
          targetId: row.id,
        },
        meta,
      );
      return {
        ...scimTokenView(row),
        token: generated.token,
        baseUrl: `${this.config.PLATFORM_PUBLIC_URL.replace(/\/$/, '')}/api/v1/scim/v2`,
      };
    });
  }

  revokeScimToken(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    id: string,
    meta: RequestMeta,
  ) {
    return this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
      const row = await tx.scimToken.findFirst({ where: { tenantId: authz.tenantId, id } });
      if (!row) throw new NotFoundException();
      const updated = row.revokedAt
        ? row
        : await tx.scimToken.update({
            where: { tenantId_id: { tenantId: authz.tenantId, id } },
            data: { revokedAt: new Date() },
          });
      await this.audit.record(
        tx,
        {
          tenantId: authz.tenantId,
          actorUserId: actor.userId,
          action: AuditAction.SCIM_TOKEN_REVOKED,
          targetType: 'scim_token',
          targetId: id,
        },
        meta,
      );
      return scimTokenView(updated);
    });
  }

  async requireSso(tx: DbTransaction, tenantId: string): Promise<TenantSsoConnection> {
    const sso = await tx.tenantSsoConnection.findUnique({ where: { tenantId } });
    if (!sso || sso.status !== SsoConnectionStatus.ACTIVE) {
      throw new UnprocessableEntityException({
        code: ErrorCode.OPERATION_NOT_ALLOWED,
        message: 'Configure an SSO connection first',
      });
    }
    return sso;
  }

  // ------------------------------------------------------------------ sessions

  /** IdP account id of a human user (subject at the configured issuer). */
  private async idpUserId(userId: string): Promise<string | null> {
    const link = await this.db.global.externalIdentity.findFirst({
      where: { userId, issuer: this.config.OIDC_ISSUER },
      select: { subject: true },
    });
    return link?.subject ?? null;
  }

  async listSessions(userId: string) {
    const subject = await this.idpUserId(userId);
    if (!subject || !this.idp.enabled)
      return { items: [], source: this.idp.enabled ? 'idp' : 'unavailable' };
    return { items: await idpCall(() => this.idp.listSessions(subject)), source: 'idp' };
  }

  /** Revokes every session of a user: platform cut-off + IdP logout (if available). */
  async revokeSessions(
    userId: string,
    actorUserId: string | null,
    tenantIdForAudit: string | null,
    meta: RequestMeta | null,
  ) {
    const now = new Date();
    await this.db.global.user.update({
      where: { id: userId },
      data: { sessionsRevokedBefore: now },
    });
    const subject = await this.idpUserId(userId);
    let idpLoggedOut = false;
    if (subject && this.idp.enabled) {
      try {
        await this.idp.logoutUser(subject);
        idpLoggedOut = true;
      } catch {
        idpLoggedOut = false;
      }
    }
    const write = (tx: DbTransaction) =>
      tx.auditLog.createMany({
        data: {
          tenantId: tenantIdForAudit,
          actorUserId,
          action: AuditAction.SESSIONS_REVOKED,
          targetType: 'user',
          targetId: userId,
          requestId: meta?.requestId ?? null,
          ipAddress: meta?.ipAddress ?? null,
          metadata: { idpLoggedOut },
        },
      });
    if (tenantIdForAudit) await this.db.tenant(tenantIdForAudit, null, write);
    else await this.db.user(userId, write);
    return { revokedBefore: now.toISOString(), idpLoggedOut };
  }
}

function scimTokenView(row: {
  id: string;
  name: string;
  displayPrefix: string;
  expiresAt: Date | null;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
}) {
  return {
    id: row.id,
    name: row.name,
    displayPrefix: row.displayPrefix,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}
