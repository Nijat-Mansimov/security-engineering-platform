import { Controller, Get, Query } from '@nestjs/common';
import { ApiProperty, ApiTags } from '@nestjs/swagger';
import { Permission } from '@sep/shared-types';
import { RequirePermission } from '../../common/auth/auth.decorators';
import {
  CurrentAuthz,
  CurrentPrincipal,
  type AuthenticatedPrincipal,
  type AuthorizationContext,
} from '../../common/auth/principal';
import {
  afterCursor,
  decodeCursor,
  PaginationQueryDto,
  toPage,
  type Page,
} from '../../common/pagination/pagination';
import { DatabaseService } from '../../infrastructure/database/database.service';

export class AuditLogDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() action!: string;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) actorUserId!: string | null;
  @ApiProperty({ nullable: true, type: String }) targetType!: string | null;
  @ApiProperty({ nullable: true, type: String }) targetId!: string | null;
  @ApiProperty({ nullable: true, type: String }) requestId!: string | null;
  @ApiProperty({ type: 'object', additionalProperties: true }) metadata!: unknown;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

@ApiTags('audit')
@Controller('tenants/:tenantId/audit-logs')
export class AuditController {
  constructor(private readonly db: DatabaseService) {}

  /** Newest first. */
  @Get()
  @RequirePermission(Permission.TENANT_AUDIT_READ)
  list(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Query() query: PaginationQueryDto,
  ): Promise<Page<AuditLogDto>> {
    const cursor = decodeCursor(query.cursor);
    return this.db.tenant(authz.tenantId, principal.userId, async (tx) => {
      const rows = await tx.auditLog.findMany({
        where: { tenantId: authz.tenantId, ...afterCursor(cursor, 'id', 'desc') },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: query.limit + 1,
      });
      return toPage(
        rows,
        query.limit,
        (r) => r,
        (r) => ({
          id: r.id,
          action: r.action,
          actorUserId: r.actorUserId,
          targetType: r.targetType,
          targetId: r.targetId,
          requestId: r.requestId,
          metadata: r.metadata,
          createdAt: r.createdAt.toISOString(),
        }),
      );
    });
  }
}
