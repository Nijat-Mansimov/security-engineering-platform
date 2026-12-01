import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiAcceptedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Permission } from '@sep/shared-types';
import {
  Authenticated,
  RequirePermission,
  RequireTenantMember,
} from '../../common/auth/auth.decorators';
import {
  CurrentAuthz,
  CurrentPrincipal,
  CurrentRequestMeta,
  type AuthenticatedPrincipal,
  type AuthorizationContext,
  type RequestMeta,
} from '../../common/auth/principal';
import { decodePageCursor, pageResult } from '../../common/pagination/pagination';
import { DatabaseService } from '../../infrastructure/database/database.service';
import { CoverageService } from './coverage.service';
import {
  CoverageQueryDto,
  IndexStatusDto,
  RuleDetailDto,
  RuleFilterQueryDto,
  RuleSearchQueryDto,
  RuleVersionDto,
  TechniqueQueryDto,
  ValidateRefQueryDto,
  ValidateRuleDto,
} from './dto/detection.dto';
import { RuleSearchService } from './rule-search.service';
import { RulesService } from './rules.service';

const REPO = { repository: 'repositoryId' } as const;

@ApiTags('detection rules')
@Controller('tenants/:tenantId/repositories/:repositoryId')
export class RepositoryRulesController {
  constructor(private readonly rules: RulesService) {}

  @Get('rules')
  @RequirePermission(Permission.REPOSITORY_READ, REPO)
  list(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Query() q: RuleFilterQueryDto,
  ) {
    return this.rules.list(a, p.userId, q);
  }

  @Get('rules/index-status')
  @RequirePermission(Permission.REPOSITORY_READ, REPO)
  @ApiOkResponse({ type: IndexStatusDto })
  indexStatus(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
  ) {
    return this.rules.indexStatus(a, p.userId);
  }

  @Get('rules/validation')
  @RequirePermission(Permission.REPOSITORY_READ, REPO)
  validateRef(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Query() q: ValidateRefQueryDto,
  ) {
    return this.rules.validateRef(a, p.userId, q);
  }

  @Post('rules/validate')
  @RequirePermission(Permission.REPOSITORY_READ, REPO)
  @HttpCode(HttpStatus.OK)
  validate(@Body() dto: ValidateRuleDto) {
    return this.rules.validateContent(dto.content);
  }

  @Post('rules/reindex')
  @RequirePermission(Permission.REPOSITORY_ADMIN, REPO)
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiAcceptedResponse()
  reindex(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
  ) {
    return this.rules.reindex(a, p, meta);
  }

  @Get('rules/:ruleId')
  @RequirePermission(Permission.REPOSITORY_READ, REPO)
  @ApiOkResponse({ type: RuleDetailDto })
  get(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Param('ruleId', new ParseUUIDPipe()) ruleId: string,
  ) {
    return this.rules.get(a, p.userId, ruleId);
  }

  @Get('rules/:ruleId/versions')
  @RequirePermission(Permission.REPOSITORY_READ, REPO)
  @ApiOkResponse({ type: [RuleVersionDto] })
  versions(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Param('ruleId', new ParseUUIDPipe()) ruleId: string,
  ) {
    return this.rules.versions(a, p.userId, ruleId);
  }
}

@ApiTags('detection rules')
@Controller('tenants/:tenantId/rules')
export class TenantRulesController {
  constructor(
    private readonly search: RuleSearchService,
    private readonly coverageService: CoverageService,
  ) {}

  /** Searches rules in every repository of the workspace the caller can read. */
  @Get('search')
  @RequireTenantMember()
  searchRules(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Query() q: RuleSearchQueryDto,
  ) {
    return this.search.searchTenant(p.userId, a.tenantId, q);
  }

  @Get('coverage')
  @RequireTenantMember()
  coverage(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Query() q: CoverageQueryDto,
  ) {
    return this.coverageService.coverage(p.userId, a.tenantId, q.repositoryId);
  }
}

@ApiTags('detection rules')
@Controller('rules')
export class PublicRulesController {
  constructor(private readonly search: RuleSearchService) {}

  /** Searches rules in public repositories of all workspaces. */
  @Get('search')
  @Authenticated()
  searchPublic(@Query() q: RuleSearchQueryDto) {
    return this.search.searchPublic(q);
  }
}

@ApiTags('mitre att&ck')
@Controller('mitre')
export class MitreController {
  constructor(private readonly db: DatabaseService) {}

  @Get('tactics')
  @Authenticated()
  async tactics() {
    const [version, tactics] = await Promise.all([
      this.db.global.referenceDataVersion.findUnique({
        where: { name: 'mitre-attack-enterprise' },
      }),
      this.db.global.mitreTactic.findMany({ orderBy: { sortOrder: 'asc' } }),
    ]);
    return {
      version: version?.version ?? null,
      items: tactics.map((t) => ({ id: t.id, shortName: t.shortName, name: t.name })),
    };
  }

  @Get('techniques')
  @Authenticated()
  async techniques(@Query() q: TechniqueQueryDto) {
    const page = decodePageCursor(q.cursor);
    const where = {
      ...(q.tactic ? { tactics: { has: q.tactic } } : {}),
      ...(q.q
        ? {
            OR: [
              { id: { startsWith: q.q.toUpperCase() } },
              { name: { contains: q.q, mode: 'insensitive' as const } },
            ],
          }
        : {}),
    };
    const [total, rows] = await Promise.all([
      this.db.global.mitreTechnique.count({ where }),
      this.db.global.mitreTechnique.findMany({
        where,
        orderBy: { id: 'asc' },
        skip: (page - 1) * q.limit,
        take: q.limit,
      }),
    ]);
    return pageResult(
      rows.map((t) => ({
        id: t.id,
        name: t.name,
        parentId: t.parentId,
        tactics: t.tactics,
        platforms: t.platforms,
      })),
      page,
      q.limit,
      total,
    );
  }
}
