import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { AuthorizationModule } from '../authorization/authorization.module';
import { MembersService } from './members.service';
import { RoleAssignmentsService } from './role-assignments.service';
import { TeamsService } from './teams.service';
import {
  MembersController,
  OrganizationRenameController,
  OrganizationsController,
  RoleAssignmentsController,
  TeamsController,
  TenantsController,
} from './tenancy.controllers';
import { TenantsService } from './tenants.service';
import { WorkspaceService } from './workspace.service';

@Module({
  imports: [AuditModule, AuthorizationModule],
  controllers: [
    TenantsController,
    OrganizationsController,
    OrganizationRenameController,
    MembersController,
    TeamsController,
    RoleAssignmentsController,
  ],
  providers: [
    WorkspaceService,
    TenantsService,
    MembersService,
    TeamsService,
    RoleAssignmentsService,
  ],
  exports: [WorkspaceService],
})
export class TenancyModule {}
