import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { isUniqueViolation, TenantKind, UserKind, UserStatus } from '@sep/database';
import type { AuthenticatedPrincipal, RequestMeta } from '../../common/auth/principal';
import { DatabaseService } from '../../infrastructure/database/database.service';
import { AuditAction, AuditService } from '../audit/audit.service';
import { WorkspaceService } from '../tenancy/workspace.service';
import { baseUsername, withRandomSuffix } from './handles';
import type { VerifiedIdentity } from './identity-provider.adapter';

/** The user revoked their sessions after this token was issued. */
export class SessionRevokedError extends Error {
  constructor() {
    super('Session revoked');
    this.name = 'SessionRevokedError';
  }
}

export class UserDeactivatedError extends Error {
  constructor() {
    super('User account is deactivated');
    this.name = 'UserDeactivatedError';
  }
}

const MAX_PROVISION_ATTEMPTS = 5;
/** Throttle last-login writes so authenticated reads do not write on every request. */
const LAST_LOGIN_WRITE_INTERVAL_MS = 15 * 60_000;

/**
 * Maps verified IdP identities to platform users (just-in-time provisioning).
 * Matching is by (issuer, subject) only. E-mail is never used to link accounts:
 * an attacker controlling an unverified e-mail at another IdP must not be able
 * to take over an existing account.
 */
@Injectable()
export class IdentityService {
  private readonly logger = new Logger(IdentityService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly workspaces: WorkspaceService,
    private readonly audit: AuditService,
  ) {}

  async resolvePrincipal(
    identity: VerifiedIdentity,
    meta: RequestMeta,
  ): Promise<AuthenticatedPrincipal> {
    const existing = await this.findByIdentity(identity);
    if (existing) return existing;

    try {
      return await this.provision(identity, meta);
    } catch (error) {
      // Concurrent first requests of the same identity: the other one won.
      if (isUniqueViolation(error, 'subject')) {
        const winner = await this.findByIdentity(identity);
        if (winner) return winner;
      }
      throw error;
    }
  }

  private async findByIdentity(identity: VerifiedIdentity): Promise<AuthenticatedPrincipal | null> {
    const link = await this.db.global.externalIdentity.findUnique({
      where: { issuer_subject: { issuer: identity.issuer, subject: identity.subject } },
      include: {
        user: {
          select: {
            id: true,
            username: true,
            status: true,
            kind: true,
            sessionsRevokedBefore: true,
          },
        },
      },
    });
    if (!link) return null;
    if (link.user.status !== UserStatus.ACTIVE || link.user.kind !== UserKind.HUMAN) {
      throw new UserDeactivatedError();
    }
    const revokedBefore = link.user.sessionsRevokedBefore;
    if (revokedBefore && identity.session.issuedAt * 1000 < revokedBefore.getTime()) {
      throw new SessionRevokedError();
    }

    if (
      !link.lastLoginAt ||
      Date.now() - link.lastLoginAt.getTime() > LAST_LOGIN_WRITE_INTERVAL_MS
    ) {
      await this.db.global.externalIdentity
        .update({ where: { id: link.id }, data: { lastLoginAt: new Date() } })
        .catch((error: unknown) =>
          this.logger.warn({ reason: (error as Error).message }, 'Could not update last login'),
        );
    }
    return {
      userId: link.user.id,
      username: link.user.username,
      kind: 'user',
      session: identity.session,
    };
  }

  private async provision(
    identity: VerifiedIdentity,
    meta: RequestMeta,
  ): Promise<AuthenticatedPrincipal> {
    const base = baseUsername(identity);
    for (let attempt = 0; attempt < MAX_PROVISION_ATTEMPTS; attempt += 1) {
      const username = attempt === 0 ? base : withRandomSuffix(base);
      const tenantId = randomUUID();
      try {
        const user = await this.db.tenant(tenantId, null, async (tx) => {
          const created = await tx.user.create({
            data: {
              username,
              email: identity.email,
              emailVerified: identity.emailVerified,
              displayName: identity.displayName,
              externalIdentities: {
                create: {
                  issuer: identity.issuer,
                  subject: identity.subject,
                  lastLoginAt: new Date(),
                },
              },
            },
          });
          await this.audit.record(
            tx,
            {
              tenantId: null,
              actorUserId: created.id,
              action: AuditAction.USER_PROVISIONED,
              targetType: 'user',
              targetId: created.id,
              metadata: { issuer: identity.issuer },
            },
            meta,
          );
          await this.workspaces.create(
            tx,
            {
              tenantId,
              kind: TenantKind.INDIVIDUAL,
              slug: username,
              name: identity.displayName ?? username,
              ownerUserId: created.id,
            },
            meta,
          );
          return created;
        });
        this.logger.log({ userId: user.id }, 'User provisioned with personal workspace');
        return {
          userId: user.id,
          username: user.username,
          kind: 'user',
          session: identity.session,
        };
      } catch (error) {
        if (isUniqueViolation(error, 'username') || isUniqueViolation(error, 'slug')) continue;
        throw error;
      }
    }
    throw new Error('Could not allocate a unique username');
  }
}
