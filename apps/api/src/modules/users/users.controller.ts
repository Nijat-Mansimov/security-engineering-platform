import { Controller, Get, NotFoundException, Param, Query } from '@nestjs/common';
import { ApiOkResponse, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import {
  DbRoleScope,
  MemberStatus,
  RepositoryVisibility,
  UserKind,
  UserStatus,
  type Prisma,
} from '@sep/database';
import {
  decodePageCursor,
  pageResult,
  PaginationQueryDto,
  type Page,
} from '../../common/pagination/pagination';
import { Authenticated } from '../../common/auth/auth.decorators';
import { CurrentPrincipal, type AuthenticatedPrincipal } from '../../common/auth/principal';
import { DatabaseService } from '../../infrastructure/database/database.service';
import { TenantDto } from '../tenancy/dto/tenancy.dto';
import { toTenantDto } from '../tenancy/mappers';
import { ContributionsDto, ContributionsService } from './contributions.service';

export class MembershipDto {
  @ApiProperty({ type: TenantDto }) tenant!: TenantDto;
  @ApiProperty({ type: [String], description: 'Workspace-level roles held directly' })
  roles!: string[];
}

export class MeDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() username!: string;
  @ApiProperty({ nullable: true, type: String }) email!: string | null;
  @ApiProperty({ nullable: true, type: String }) displayName!: string | null;
  @ApiProperty({ type: [MembershipDto] }) memberships!: MembershipDto[];
}

export class UserSearchQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Matches username and display name', example: 'nijat' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(100)
  q?: string;
}

/** Public part of a user: no e-mail, no memberships. */
export class UserSummaryDto {
  @ApiProperty() username!: string;
  @ApiProperty({ nullable: true, type: String }) displayName!: string | null;
}

export class UserProfileDto extends UserSummaryDto {
  @ApiProperty({ format: 'date-time' }) joinedAt!: string;
  @ApiProperty({ description: "Public repositories in the user's personal workspace" })
  publicRepositories!: number;
}

export class ContributionsQueryDto {
  @ApiPropertyOptional({ description: 'Calendar year; omit for the last year', example: 2026 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(2000)
  @Max(2100)
  year?: number;
}

@ApiTags('users')
@Controller('users')
export class UsersController {
  constructor(
    private readonly db: DatabaseService,
    private readonly contributions: ContributionsService,
  ) {}

  @Get('me')
  @Authenticated()
  @ApiOkResponse({ type: MeDto })
  me(@CurrentPrincipal() principal: AuthenticatedPrincipal): Promise<MeDto> {
    return this.db.user(principal.userId, async (tx) => {
      const user = await tx.user.findUnique({
        where: { id: principal.userId },
        select: { id: true, username: true, email: true, displayName: true },
      });
      if (!user) throw new NotFoundException();
      const memberships = await tx.tenantMember.findMany({
        where: { userId: principal.userId, status: MemberStatus.ACTIVE },
        orderBy: { createdAt: 'asc' },
        take: 100,
        include: {
          tenant: true,
          roleAssignments: { where: { scope: DbRoleScope.TENANT }, select: { roleKey: true } },
        },
      });
      return {
        ...user,
        memberships: memberships.map((m) => ({
          tenant: toTenantDto(m.tenant),
          roles: m.roleAssignments.map((a) => a.roleKey),
        })),
      };
    });
  }

  /** Platform-wide user directory (active people only, never e-mail addresses). */
  @Get('search')
  @Authenticated()
  async search(@Query() query: UserSearchQueryDto): Promise<Page<UserSummaryDto>> {
    const page = decodePageCursor(query.cursor);
    const q = query.q?.trim();
    const where: Prisma.UserWhereInput = {
      status: UserStatus.ACTIVE,
      kind: UserKind.HUMAN,
      ...(q
        ? {
            OR: [
              { username: { contains: q.toLowerCase() } },
              { displayName: { contains: q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const [rows, total] = await Promise.all([
      this.db.global.user.findMany({
        where,
        select: { username: true, displayName: true },
        orderBy: [{ username: 'asc' }],
        skip: (page - 1) * query.limit,
        take: query.limit,
      }),
      this.db.global.user.count({ where }),
    ]);
    return pageResult(rows, page, query.limit, total);
  }

  @Get('by-username/:username')
  @Authenticated()
  @ApiOkResponse({ type: UserProfileDto })
  async profile(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param('username') username: string,
  ): Promise<UserProfileDto> {
    const user = await this.db.global.user.findFirst({
      where: { username: username.toLowerCase(), status: UserStatus.ACTIVE, kind: UserKind.HUMAN },
      select: { id: true, username: true, displayName: true, createdAt: true },
    });
    if (!user) throw new NotFoundException();
    // Counted in the caller's context: RLS shows public repositories of other tenants.
    // Personal workspaces use the username as namespace (shared with team slugs).
    const publicRepositories = await this.db.user(principal.userId, (tx) =>
      tx.repository.count({
        where: { ownerSlug: user.username, visibility: RepositoryVisibility.PUBLIC },
      }),
    );
    return {
      username: user.username,
      displayName: user.displayName,
      joinedAt: user.createdAt.toISOString(),
      publicRepositories,
    };
  }

  /**
   * Contribution graph and activity, limited to repositories the caller can
   * read (public ones and, as a member, those RBAC allows).
   */
  @Get('by-username/:username/contributions')
  @Authenticated()
  @ApiOkResponse({ type: ContributionsDto })
  contributionsOf(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param('username') username: string,
    @Query() query: ContributionsQueryDto,
  ): Promise<ContributionsDto> {
    return this.contributions.forUser(principal.userId, username, query.year);
  }
}
