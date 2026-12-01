import { randomBytes, randomUUID } from 'node:crypto';
import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { EnvelopeCipher } from '@sep/crypto';
import { WebhookStatus, type WebhookDelivery, type WebhookSubscription } from '@sep/database';
import type { SafeHttpClient } from '@sep/integration-sdk';
import { ErrorCode, WebhookEventType } from '@sep/shared-types';
import type {
  AuthenticatedPrincipal,
  AuthorizationContext,
  RequestMeta,
} from '../../common/auth/principal';
import {
  afterCursor,
  decodeCursor,
  toPage,
  type Page,
  type PaginationQueryDto,
} from '../../common/pagination/pagination';
import { DatabaseService } from '../../infrastructure/database/database.service';
import {
  CREDENTIAL_CIPHER,
  OUTBOUND_HTTP,
  assertDestinationAllowed,
  webhookSecretAad,
} from '../../infrastructure/integrations/integrations-infra.module';
import { AuditAction, AuditService } from '../audit/audit.service';
import type { CreateWebhookDto, UpdateWebhookDto } from './dto';
import { WebhookEventsService } from './webhook-events.service';

export interface WebhookView {
  id: string;
  organizationId: string;
  url: string;
  description: string | null;
  events: string[];
  status: WebhookStatus;
  disabledReason: string | null;
  consecutiveFailures: number;
  version: number;
  createdAt: string;
  updatedAt: string;
}

function newSecret(): string {
  return `whsec_${randomBytes(32).toString('base64url')}`;
}

/** Customer webhook subscriptions (ADR-0015). Secrets are shown only on create/rotate. */
@Injectable()
export class WebhooksService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly events: WebhookEventsService,
    @Inject(CREDENTIAL_CIPHER) private readonly cipher: EnvelopeCipher,
    @Inject(OUTBOUND_HTTP) private readonly http: SafeHttpClient,
  ) {}

  list(
    authz: AuthorizationContext,
    userId: string,
    q: PaginationQueryDto,
  ): Promise<Page<WebhookView>> {
    const cursor = decodeCursor(q.cursor);
    return this.db.tenant(authz.tenantId, userId, async (tx) => {
      const rows = await tx.webhookSubscription.findMany({
        where: {
          tenantId: authz.tenantId,
          organizationId: authz.organizationId ?? '',
          ...afterCursor(cursor, 'id'),
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: q.limit + 1,
      });
      return toPage(rows, q.limit, (r) => r, toView);
    });
  }

  get(authz: AuthorizationContext, userId: string, id: string): Promise<WebhookView> {
    return this.db.tenant(authz.tenantId, userId, async (tx) =>
      toView(await this.find(tx, authz, id)),
    );
  }

  async create(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    dto: CreateWebhookDto,
    meta: RequestMeta,
  ): Promise<WebhookView & { secret: string }> {
    await assertDestinationAllowed(this.http, dto.url, 'url');
    const id = randomUUID();
    const secret = newSecret();
    const { envelope } = await this.cipher.encrypt(secret, webhookSecretAad(authz.tenantId, id));
    const row = await this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
      const created = await tx.webhookSubscription.create({
        data: {
          id,
          tenantId: authz.tenantId,
          organizationId: authz.organizationId ?? '',
          url: dto.url,
          description: dto.description ?? null,
          events: dto.events,
          secretCiphertext: envelope,
          createdByUserId: actor.userId,
        },
      });
      await this.audit.record(
        tx,
        {
          tenantId: authz.tenantId,
          actorUserId: actor.userId,
          action: AuditAction.WEBHOOK_CREATED,
          targetType: 'webhook_subscription',
          targetId: id,
          metadata: { host: new URL(dto.url).host, events: dto.events },
        },
        meta,
      );
      return created;
    });
    return { ...toView(row), secret };
  }

  async update(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    id: string,
    dto: UpdateWebhookDto,
    meta: RequestMeta,
  ): Promise<WebhookView> {
    if (dto.url) await assertDestinationAllowed(this.http, dto.url, 'url');
    return this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
      await this.find(tx, authz, id);
      const reactivate = dto.status === 'ACTIVE';
      const result = await tx.webhookSubscription.updateMany({
        where: { tenantId: authz.tenantId, id, version: dto.version },
        data: {
          ...(dto.url ? { url: dto.url } : {}),
          ...(dto.description !== undefined ? { description: dto.description } : {}),
          ...(dto.events ? { events: dto.events } : {}),
          ...(dto.status
            ? {
                status: dto.status,
                disabledReason: dto.status === 'DISABLED' ? 'manual' : null,
                ...(reactivate ? { consecutiveFailures: 0 } : {}),
              }
            : {}),
          version: { increment: 1 },
        },
      });
      if (result.count === 0) throw staleVersion();
      await this.audit.record(
        tx,
        {
          tenantId: authz.tenantId,
          actorUserId: actor.userId,
          action: AuditAction.WEBHOOK_UPDATED,
          targetType: 'webhook_subscription',
          targetId: id,
          metadata: { fields: Object.keys(dto).filter((k) => k !== 'version') },
        },
        meta,
      );
      return toView(await this.find(tx, authz, id));
    });
  }

  async rotateSecret(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    id: string,
    meta: RequestMeta,
  ): Promise<{ id: string; secret: string }> {
    const secret = newSecret();
    const { envelope } = await this.cipher.encrypt(secret, webhookSecretAad(authz.tenantId, id));
    await this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
      await this.find(tx, authz, id);
      await tx.webhookSubscription.update({
        where: { tenantId_id: { tenantId: authz.tenantId, id } },
        data: { secretCiphertext: envelope, version: { increment: 1 } },
      });
      await this.audit.record(
        tx,
        {
          tenantId: authz.tenantId,
          actorUserId: actor.userId,
          action: AuditAction.WEBHOOK_SECRET_ROTATED,
          targetType: 'webhook_subscription',
          targetId: id,
        },
        meta,
      );
    });
    return { id, secret };
  }

  async remove(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    id: string,
    meta: RequestMeta,
  ) {
    await this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
      await this.find(tx, authz, id);
      await tx.webhookSubscription.delete({
        where: { tenantId_id: { tenantId: authz.tenantId, id } },
      });
      await this.audit.record(
        tx,
        {
          tenantId: authz.tenantId,
          actorUserId: actor.userId,
          action: AuditAction.WEBHOOK_DELETED,
          targetType: 'webhook_subscription',
          targetId: id,
        },
        meta,
      );
    });
  }

  async ping(authz: AuthorizationContext, userId: string, id: string, meta: RequestMeta) {
    const sub = await this.db.tenant(authz.tenantId, userId, (tx) => this.find(tx, authz, id));
    const eventId = await this.events.emit({
      tenantId: authz.tenantId,
      organizationId: sub.organizationId,
      type: WebhookEventType.WEBHOOK_PING,
      data: { subscriptionId: sub.id },
      correlationId: meta.requestId,
      subscriptionId: sub.id,
    });
    return { eventId };
  }

  deliveries(authz: AuthorizationContext, userId: string, id: string, q: PaginationQueryDto) {
    const cursor = decodeCursor(q.cursor);
    return this.db.tenant(authz.tenantId, userId, async (tx) => {
      await this.find(tx, authz, id);
      const rows = await tx.webhookDelivery.findMany({
        where: {
          tenantId: authz.tenantId,
          subscriptionId: id,
          ...afterCursor(cursor, 'id', 'desc'),
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: q.limit + 1,
      });
      return toPage(rows, q.limit, (r) => r, deliveryView);
    });
  }

  private async find(
    tx: Parameters<Parameters<DatabaseService['tenant']>[2]>[0],
    authz: AuthorizationContext,
    id: string,
  ): Promise<WebhookSubscription> {
    const row = await tx.webhookSubscription.findFirst({
      where: { tenantId: authz.tenantId, organizationId: authz.organizationId ?? '', id },
    });
    if (!row) throw new NotFoundException();
    return row;
  }
}

function staleVersion() {
  return new ConflictException({
    code: ErrorCode.CONFLICT,
    message: 'The resource was changed; reload and retry',
  });
}

function toView(row: WebhookSubscription): WebhookView {
  return {
    id: row.id,
    organizationId: row.organizationId,
    url: row.url,
    description: row.description,
    events: row.events,
    status: row.status,
    disabledReason: row.disabledReason,
    consecutiveFailures: row.consecutiveFailures,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function deliveryView(row: WebhookDelivery) {
  return {
    id: row.id,
    eventId: row.eventId,
    eventType: row.eventType,
    status: row.status,
    attempts: row.attempts,
    responseStatus: row.responseStatus,
    errorCode: row.errorCode,
    createdAt: row.createdAt.toISOString(),
    lastAttemptAt: row.lastAttemptAt?.toISOString() ?? null,
    deliveredAt: row.deliveredAt?.toISOString() ?? null,
  };
}
