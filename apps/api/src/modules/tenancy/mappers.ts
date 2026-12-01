import type { MemberRole, Organization, Team, Tenant } from '@sep/database';
import type { OrganizationDto, RoleAssignmentDto, TeamDto, TenantDto } from './dto/tenancy.dto';

export const toTenantDto = (t: Tenant): TenantDto => ({
  id: t.id,
  slug: t.slug,
  name: t.name,
  kind: t.kind,
  status: t.status,
  createdAt: t.createdAt.toISOString(),
});

export const toOrganizationDto = (o: Organization): OrganizationDto => ({
  id: o.id,
  tenantId: o.tenantId,
  slug: o.slug,
  name: o.name,
  description: o.description,
  createdAt: o.createdAt.toISOString(),
});

export const toTeamDto = (t: Team): TeamDto => ({
  id: t.id,
  organizationId: t.organizationId,
  slug: t.slug,
  name: t.name,
  description: t.description,
  createdAt: t.createdAt.toISOString(),
});

export const toRoleAssignmentDto = (a: MemberRole): RoleAssignmentDto => ({
  id: a.id,
  roleKey: a.roleKey,
  scope: a.scope,
  principalType: a.userId ? 'user' : 'team',
  principalId: a.principalKey,
  organizationId: a.organizationId,
  teamId: a.teamId,
  repositoryId: a.repositoryId,
  createdAt: a.createdAt.toISOString(),
});
