import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { isUniqueViolation, type FieldMappingSet, type Prisma } from '@sep/database';
import { ErrorCode } from '@sep/shared-types';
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
import { AuditAction, AuditService } from '../audit/audit.service';
import type { CreateFieldMappingSetDto, UpdateFieldMappingSetDto } from './dto/conversions.dto';

export interface FieldMappingSetView {
  id: string;
  organizationId: string;
  name: string;
  description: string | null;
  fields: unknown;
  sources: unknown;
  version: number;
  createdByUserId: string | null;
  createdAt: string;
  updatedAt: string;
}

function toView(row: FieldMappingSet): FieldMappingSetView {
  return {
    id: row.id,
    organizationId: row.organizationId,
    name: row.name,
    description: row.description,
    fields: row.fields,
    sources: row.sources,
    version: row.version,
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Plain JSON copies of validated DTO arrays (no class instances in JSONB). */
function payload(dto: CreateFieldMappingSetDto): {
  fields: Prisma.InputJsonArray;
  sources: Prisma.InputJsonArray;
} {
  return {
    fields: dto.fields.map((f) => ({
      dialect: f.dialect,
      source: f.source,
      canonical: f.canonical,
      native: f.native,
    })),
    sources: dto.sources.map((s) => ({
      dialect: s.dialect,
      source: s.source,
      container: { kind: s.container?.kind ?? null, name: s.container?.name ?? null },
      predicates: s.predicates.map((p) => ({
        field: p.field,
        value: p.value,
        kind: p.kind ?? 'string',
      })),
    })),
  };
}

const nameTaken = () =>
  new ConflictException({
    code: ErrorCode.CONFLICT,
    message: 'A field mapping set with this name exists',
  });

/**
 * Organization-level overrides of the converter mapping profile (container,
 * source selectors and field names per dialect). The converter validates them
 * against its profile at conversion time.
 */
@Injectable()
export class FieldMappingsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  list(
    authz: AuthorizationContext,
    userId: string,
    query: PaginationQueryDto,
  ): Promise<Page<FieldMappingSetView>> {
    const cursor = decodeCursor(query.cursor);
    return this.db.tenant(authz.tenantId, userId, async (tx) => {
      const rows = await tx.fieldMappingSet.findMany({
        where: {
          tenantId: authz.tenantId,
          organizationId: authz.organizationId ?? '',
          ...afterCursor(cursor, 'id'),
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: query.limit + 1,
      });
      return toPage(rows, query.limit, (r) => r, toView);
    });
  }

  get(authz: AuthorizationContext, userId: string, id: string): Promise<FieldMappingSetView> {
    return this.db.tenant(authz.tenantId, userId, async (tx) => {
      const row = await tx.fieldMappingSet.findFirst({
        where: { tenantId: authz.tenantId, organizationId: authz.organizationId ?? '', id },
      });
      if (!row) throw new NotFoundException();
      return toView(row);
    });
  }

  create(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    dto: CreateFieldMappingSetDto,
    meta: RequestMeta,
  ): Promise<FieldMappingSetView> {
    return this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
      let row: FieldMappingSet;
      try {
        row = await tx.fieldMappingSet.create({
          data: {
            tenantId: authz.tenantId,
            organizationId: authz.organizationId ?? '',
            name: dto.name,
            description: dto.description || null,
            ...payload(dto),
            createdByUserId: actor.userId,
          },
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw nameTaken();
        throw error;
      }
      await this.record(tx, authz, actor, AuditAction.FIELD_MAPPING_CREATED, row, meta);
      return toView(row);
    });
  }

  update(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    id: string,
    dto: UpdateFieldMappingSetDto,
    meta: RequestMeta,
  ): Promise<FieldMappingSetView> {
    return this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
      const where = { tenantId: authz.tenantId, organizationId: authz.organizationId ?? '', id };
      let count: number;
      try {
        ({ count } = await tx.fieldMappingSet.updateMany({
          where: { ...where, version: dto.version },
          data: {
            name: dto.name,
            description: dto.description || null,
            ...payload(dto),
            version: { increment: 1 },
          },
        }));
      } catch (error) {
        if (isUniqueViolation(error)) throw nameTaken();
        throw error;
      }
      const row = await tx.fieldMappingSet.findFirst({ where });
      if (!row) throw new NotFoundException();
      if (count === 0) {
        throw new ConflictException({
          code: ErrorCode.CONFLICT,
          message: 'The field mapping set was changed by someone else; reload it',
        });
      }
      await this.record(tx, authz, actor, AuditAction.FIELD_MAPPING_UPDATED, row, meta);
      return toView(row);
    });
  }

  remove(
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    id: string,
    meta: RequestMeta,
  ): Promise<void> {
    return this.db.tenant(authz.tenantId, actor.userId, async (tx) => {
      const row = await tx.fieldMappingSet.findFirst({
        where: { tenantId: authz.tenantId, organizationId: authz.organizationId ?? '', id },
      });
      if (!row) throw new NotFoundException();
      await tx.fieldMappingSet.deleteMany({ where: { tenantId: authz.tenantId, id } });
      await this.record(tx, authz, actor, AuditAction.FIELD_MAPPING_DELETED, row, meta);
    });
  }

  private record(
    tx: Prisma.TransactionClient,
    authz: AuthorizationContext,
    actor: AuthenticatedPrincipal,
    action: AuditAction,
    row: FieldMappingSet,
    meta: RequestMeta,
  ): Promise<void> {
    return this.audit.record(
      tx,
      {
        tenantId: authz.tenantId,
        actorUserId: actor.userId,
        action,
        targetType: 'field_mapping_set',
        targetId: row.id,
        metadata: { name: row.name, version: row.version },
      },
      meta,
    );
  }
}
