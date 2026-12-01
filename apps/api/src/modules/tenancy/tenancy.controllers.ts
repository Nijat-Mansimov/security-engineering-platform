import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiExtraModels,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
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
import { PaginationQueryDto, type Page } from '../../common/pagination/pagination';
import {
  AddMemberDto,
  AddTeamMemberDto,
  CreatedWorkspaceDto,
  CreateOrganizationDto,
  CreateRoleAssignmentDto,
  CreateTeamDto,
  MemberDto,
  OrganizationDto,
  RenameOrganizationDto,
  RoleAssignmentDto,
  TeamDto,
  TeamMemberDto,
  TenantDto,
  UpdateOrganizationDto,
  UpdateTenantDto,
} from './dto/tenancy.dto';
import { MembersService } from './members.service';
import { RoleAssignmentsService } from './role-assignments.service';
import { TeamsService } from './teams.service';
import { TenantsService } from './tenants.service';

const pageOf = (model: new () => unknown) => ({
  schema: {
    type: 'object',
    properties: {
      items: { type: 'array', items: { $ref: getSchemaPath(model) } },
      nextCursor: { type: 'string', nullable: true },
    },
  },
});

const ORG_PARAMS = { organization: 'organizationId' } as const;
const TEAM_PARAMS = { organization: 'organizationId', team: 'teamId' } as const;

@ApiTags('tenants')
@ApiExtraModels(TenantDto, OrganizationDto)
@Controller('tenants')
export class TenantsController {
  constructor(private readonly tenants: TenantsService) {}

  @Get()
  @Authenticated()
  @ApiOkResponse(pageOf(TenantDto))
  list(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Query() query: PaginationQueryDto,
  ): Promise<Page<TenantDto>> {
    return this.tenants.listForUser(principal.userId, query);
  }

  @Get(':tenantId')
  @RequirePermission(Permission.TENANT_READ)
  @ApiOkResponse({ type: TenantDto })
  get(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
  ) {
    return this.tenants.get(authz, principal.userId);
  }

  @Patch(':tenantId')
  @RequirePermission(Permission.TENANT_SETTINGS_MANAGE)
  @ApiOkResponse({ type: TenantDto })
  update(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Body() dto: UpdateTenantDto,
    @CurrentRequestMeta() meta: RequestMeta,
  ) {
    return this.tenants.update(authz, principal, dto, meta);
  }

  @Get(':tenantId/organizations')
  @RequirePermission(Permission.ORGANIZATION_READ)
  @ApiOkResponse(pageOf(OrganizationDto))
  listOrganizations(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Query() query: PaginationQueryDto,
  ) {
    return this.tenants.listOrganizations(authz, principal.userId, query);
  }

  @Get(':tenantId/organizations/:organizationId')
  @RequirePermission(Permission.ORGANIZATION_READ, ORG_PARAMS)
  @ApiOkResponse({ type: OrganizationDto })
  getOrganization(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
  ) {
    return this.tenants.getOrganization(authz, principal.userId);
  }

  @Patch(':tenantId/organizations/:organizationId')
  @RequirePermission(Permission.ORGANIZATION_MANAGE, ORG_PARAMS)
  @ApiOkResponse({ type: OrganizationDto })
  updateOrganization(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Body() dto: UpdateOrganizationDto,
    @CurrentRequestMeta() meta: RequestMeta,
  ) {
    return this.tenants.updateOrganization(authz, principal, dto, meta);
  }
}

@ApiTags('organizations')
@Controller('tenants/:tenantId/organizations/:organizationId/rename')
export class OrganizationRenameController {
  constructor(private readonly tenants: TenantsService) {}

  @Post()
  @RequirePermission(Permission.ORGANIZATION_MANAGE, ORG_PARAMS)
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: OrganizationDto })
  rename(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Body() dto: RenameOrganizationDto,
    @CurrentRequestMeta() meta: RequestMeta,
  ) {
    return this.tenants.renameOrganization(authz, principal, dto, meta);
  }
}

@ApiTags('organizations')
@Controller('organizations')
export class OrganizationsController {
  constructor(private readonly tenants: TenantsService) {}

  /** Creates a team workspace: a new tenant with one organization, owned by the caller. */
  @Post()
  @Authenticated()
  @ApiCreatedResponse({ type: CreatedWorkspaceDto })
  create(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Body() dto: CreateOrganizationDto,
    @CurrentRequestMeta() meta: RequestMeta,
  ) {
    return this.tenants.createTeamWorkspace(principal, dto, meta);
  }
}

@ApiTags('members')
@ApiExtraModels(MemberDto)
@Controller('tenants/:tenantId/members')
export class MembersController {
  constructor(private readonly members: MembersService) {}

  @Get()
  @RequirePermission(Permission.TENANT_MEMBERS_READ)
  @ApiOkResponse(pageOf(MemberDto))
  list(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Query() query: PaginationQueryDto,
  ) {
    return this.members.list(authz, principal.userId, query);
  }

  @Post()
  @RequirePermission(Permission.TENANT_MEMBERS_MANAGE)
  @ApiCreatedResponse({ type: MemberDto })
  add(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Body() dto: AddMemberDto,
    @CurrentRequestMeta() meta: RequestMeta,
  ) {
    return this.members.add(authz, principal, dto, meta);
  }

  @Delete(':userId')
  @RequirePermission(Permission.TENANT_MEMBERS_MANAGE)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse()
  remove(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @CurrentRequestMeta() meta: RequestMeta,
  ) {
    return this.members.remove(authz, principal, userId, meta);
  }
}

@ApiTags('teams')
@ApiExtraModels(TeamDto, TeamMemberDto)
@Controller('tenants/:tenantId/organizations/:organizationId/teams')
export class TeamsController {
  constructor(private readonly teams: TeamsService) {}

  @Post()
  @RequirePermission(Permission.TEAM_CREATE, ORG_PARAMS)
  @ApiCreatedResponse({ type: TeamDto })
  create(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Body() dto: CreateTeamDto,
    @CurrentRequestMeta() meta: RequestMeta,
  ) {
    return this.teams.create(authz, principal, dto, meta);
  }

  @Get()
  @RequirePermission(Permission.TEAM_READ, ORG_PARAMS)
  @ApiOkResponse(pageOf(TeamDto))
  list(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Query() query: PaginationQueryDto,
  ) {
    return this.teams.list(authz, principal.userId, query);
  }

  @Get(':teamId')
  @RequirePermission(Permission.TEAM_READ, TEAM_PARAMS)
  @ApiOkResponse({ type: TeamDto })
  get(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
  ) {
    return this.teams.get(authz, principal.userId);
  }

  @Delete(':teamId')
  @RequirePermission(Permission.TEAM_MANAGE, TEAM_PARAMS)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse()
  delete(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
  ) {
    return this.teams.delete(authz, principal, meta);
  }

  @Get(':teamId/members')
  @RequirePermission(Permission.TEAM_READ, TEAM_PARAMS)
  @ApiOkResponse(pageOf(TeamMemberDto))
  listMembers(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Query() query: PaginationQueryDto,
  ) {
    return this.teams.listMembers(authz, principal.userId, query);
  }

  @Post(':teamId/members')
  @RequirePermission(Permission.TEAM_MEMBERS_MANAGE, TEAM_PARAMS)
  @ApiCreatedResponse({ type: TeamMemberDto })
  addMember(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Body() dto: AddTeamMemberDto,
    @CurrentRequestMeta() meta: RequestMeta,
  ) {
    return this.teams.addMember(authz, principal, dto, meta);
  }

  @Delete(':teamId/members/:userId')
  @RequirePermission(Permission.TEAM_MEMBERS_MANAGE, TEAM_PARAMS)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse()
  removeMember(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @CurrentRequestMeta() meta: RequestMeta,
  ) {
    return this.teams.removeMember(authz, principal, userId, meta);
  }
}

@ApiTags('role-assignments')
@ApiExtraModels(RoleAssignmentDto)
@Controller('tenants/:tenantId/role-assignments')
export class RoleAssignmentsController {
  constructor(private readonly assignments: RoleAssignmentsService) {}

  @Get()
  @RequirePermission(Permission.TENANT_MEMBERS_READ)
  @ApiOkResponse(pageOf(RoleAssignmentDto))
  list(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Query() query: PaginationQueryDto,
  ) {
    return this.assignments.list(authz, principal.userId, query);
  }

  /** Scope-specific `role.assign` + anti-escalation are enforced by the service. */
  @Post()
  @RequireTenantMember()
  @ApiCreatedResponse({ type: RoleAssignmentDto })
  create(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Body() dto: CreateRoleAssignmentDto,
    @CurrentRequestMeta() meta: RequestMeta,
  ) {
    return this.assignments.create(authz.tenantId, principal, dto, meta);
  }

  @Delete(':assignmentId')
  @RequireTenantMember()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse()
  delete(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param('assignmentId', new ParseUUIDPipe()) assignmentId: string,
    @CurrentRequestMeta() meta: RequestMeta,
  ) {
    return this.assignments.delete(authz.tenantId, principal, assignmentId, meta);
  }
}
