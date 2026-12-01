import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/;
const SLUG_MESSAGE = 'slug must be 1-39 lower-case letters, digits or inner hyphens';

// ---------------- Requests ----------------

export class CreateOrganizationDto {
  @ApiProperty({ example: 'acme-soc', pattern: SLUG_PATTERN.source })
  @IsString()
  @Matches(SLUG_PATTERN, { message: SLUG_MESSAGE })
  slug!: string;

  @ApiProperty({ example: 'ACME SOC' })
  @Transform(trim)
  @IsString()
  @Length(1, 100)
  name!: string;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  description?: string;
}

export class UpdateTenantDto {
  @ApiProperty({ example: 'ACME Security' })
  @Transform(trim)
  @IsString()
  @Length(1, 100)
  name!: string;
}

export class UpdateOrganizationDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(1, 100)
  name?: string;

  @ApiPropertyOptional({ maxLength: 500, nullable: true })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  description?: string;
}

export class RenameOrganizationDto {
  @ApiProperty({ example: 'acme-security', pattern: SLUG_PATTERN.source })
  @IsString()
  @Matches(SLUG_PATTERN, { message: SLUG_MESSAGE })
  slug!: string;
}

export class AddMemberDto {
  @ApiProperty({ example: 'jdoe' })
  @IsString()
  @Matches(SLUG_PATTERN, { message: 'username is invalid' })
  username!: string;

  @ApiPropertyOptional({
    enum: ['tenant.member', 'tenant.admin', 'tenant.owner'],
    default: 'tenant.member',
  })
  @IsOptional()
  @IsIn(['tenant.member', 'tenant.admin', 'tenant.owner'])
  roleKey?: string;
}

export class CreateTeamDto {
  @ApiProperty({ example: 'detection-engineering' })
  @IsString()
  @Matches(SLUG_PATTERN, { message: SLUG_MESSAGE })
  slug!: string;

  @ApiProperty({ example: 'Detection Engineering' })
  @Transform(trim)
  @IsString()
  @Length(1, 100)
  name!: string;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  description?: string;
}

export class AddTeamMemberDto {
  @ApiProperty({ example: 'jdoe' })
  @IsString()
  @Matches(SLUG_PATTERN, { message: 'username is invalid' })
  username!: string;
}

export class CreateRoleAssignmentDto {
  @ApiProperty({ example: 'organization.admin' })
  @IsString()
  @MaxLength(64)
  roleKey!: string;

  @ApiProperty({ enum: ['user', 'team'] })
  @IsIn(['user', 'team'])
  principalType!: 'user' | 'team';

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  principalId!: string;

  @ApiProperty({ enum: ['TENANT', 'ORGANIZATION', 'TEAM', 'REPOSITORY'] })
  @IsIn(['TENANT', 'ORGANIZATION', 'TEAM', 'REPOSITORY'])
  scopeType!: 'TENANT' | 'ORGANIZATION' | 'TEAM' | 'REPOSITORY';

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Organization, team or repository id (not for TENANT)',
  })
  @ValidateIf(
    (dto: CreateRoleAssignmentDto) => dto.scopeType !== 'TENANT' || dto.scopeId !== undefined,
  )
  @IsUUID()
  scopeId?: string;
}

// ---------------- Responses ----------------

export class TenantDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() slug!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: ['INDIVIDUAL', 'TEAM', 'ENTERPRISE'] }) kind!: string;
  @ApiProperty({ enum: ['ACTIVE', 'SUSPENDED'] }) status!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class OrganizationDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) tenantId!: string;
  @ApiProperty() slug!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ nullable: true, type: String }) description!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class UserSummaryDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() username!: string;
  @ApiProperty({ nullable: true, type: String }) displayName!: string | null;
}

export class RoleAssignmentDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() roleKey!: string;
  @ApiProperty({ enum: ['TENANT', 'ORGANIZATION', 'TEAM', 'REPOSITORY'] }) scope!: string;
  @ApiProperty({ enum: ['user', 'team'] }) principalType!: 'user' | 'team';
  @ApiProperty({ format: 'uuid' }) principalId!: string;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) organizationId!: string | null;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) teamId!: string | null;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) repositoryId!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class MemberDto {
  @ApiProperty({ type: UserSummaryDto }) user!: UserSummaryDto;
  @ApiProperty({ enum: ['ACTIVE', 'SUSPENDED'] }) status!: string;
  @ApiProperty({ type: [RoleAssignmentDto] }) roles!: RoleAssignmentDto[];
  @ApiProperty({ format: 'date-time' }) joinedAt!: string;
}

export class TeamDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) organizationId!: string;
  @ApiProperty() slug!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ nullable: true, type: String }) description!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class TeamMemberDto {
  @ApiProperty({ type: UserSummaryDto }) user!: UserSummaryDto;
  @ApiProperty({ format: 'date-time' }) addedAt!: string;
}

export class CreatedWorkspaceDto {
  @ApiProperty({ type: TenantDto }) tenant!: TenantDto;
  @ApiProperty({ type: OrganizationDto }) organization!: OrganizationDto;
}
