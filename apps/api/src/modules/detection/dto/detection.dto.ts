import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';
import { PaginationQueryDto } from '../../../common/pagination/pagination';

const SEVERITIES = ['INFORMATIONAL', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];
const STATUSES = ['EXPERIMENTAL', 'TEST', 'STABLE', 'DEPRECATED'];
const VALIDATION = ['VALID', 'WARNING', 'INVALID'];
const csv = ({ value }: { value: unknown }) =>
  typeof value === 'string'
    ? value
        .split(',')
        .map((v) => v.trim().toUpperCase())
        .filter(Boolean)
    : value;

export class RuleFilterQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Comma-separated', example: 'HIGH,CRITICAL' })
  @IsOptional()
  @Transform(csv)
  @IsIn(SEVERITIES, { each: true })
  severity?: string[];

  @ApiPropertyOptional({ description: 'Comma-separated' })
  @IsOptional()
  @Transform(csv)
  @IsIn(STATUSES, { each: true })
  status?: string[];

  @ApiPropertyOptional({ enum: VALIDATION })
  @IsOptional()
  @IsIn(VALIDATION)
  validationStatus?: string;

  @ApiPropertyOptional({ example: 'T1003', description: 'Includes sub-techniques' })
  @IsOptional()
  @Matches(/^T\d{4}(?:\.\d{3})?$/)
  technique?: string;

  @ApiPropertyOptional({ example: 'TA0006' })
  @IsOptional()
  @Matches(/^TA\d{4}$/)
  tactic?: string;

  @ApiPropertyOptional({ example: 'xql' })
  @IsOptional()
  @Matches(/^[a-z][a-z0-9-]{0,31}$/)
  language?: string;

  @ApiPropertyOptional({ description: 'Substring of the rule name' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;
}

export class RuleSearchQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    description: 'Full-text query (name, description, query text, ATT&CK ids, telemetry)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  q?: string;

  @ApiPropertyOptional({ description: 'Comma-separated', example: 'HIGH,CRITICAL' })
  @IsOptional()
  @Transform(csv)
  @IsIn(SEVERITIES, { each: true })
  severity?: string[];

  @ApiPropertyOptional({ description: 'Comma-separated' })
  @IsOptional()
  @Transform(csv)
  @IsIn(STATUSES, { each: true })
  status?: string[];

  @ApiPropertyOptional() @IsOptional() @Matches(/^T\d{4}(?:\.\d{3})?$/) technique?: string;
  @ApiPropertyOptional() @IsOptional() @Matches(/^TA\d{4}$/) tactic?: string;
  @ApiPropertyOptional() @IsOptional() @Matches(/^[a-z][a-z0-9-]{0,31}$/) language?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(64) platform?: string;
  @ApiPropertyOptional({ enum: VALIDATION })
  @IsOptional()
  @IsIn(VALIDATION)
  validationStatus?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() repositoryId?: string;
}

export class CoverageQueryDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'Limit to one repository' })
  @IsOptional()
  @IsUUID()
  repositoryId?: string;
}

export class TechniqueQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) q?: string;
  @ApiPropertyOptional({ example: 'credential-access' })
  @IsOptional()
  @Matches(/^[a-z-]{3,64}$/)
  tactic?: string;
}

export class ValidateRuleDto {
  @ApiProperty({ description: 'Rule file content (YAML, sep.detection/v1 or Sigma)' })
  @IsString()
  @MaxLength(262_144)
  content!: string;
}

export class ValidateRefQueryDto {
  @ApiPropertyOptional({ description: 'Branch, tag or commit (default branch if omitted)' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  ref?: string;
}

export class ValidationIssueDto {
  @ApiProperty({ enum: ['error', 'warning'] }) severity!: string;
  @ApiProperty() code!: string;
  @ApiProperty() message!: string;
  @ApiPropertyOptional() field?: string;
}

export class RuleSummaryDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() ruleUid!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: ['SEP_DETECTION_V1', 'SIGMA'] }) format!: string;
  @ApiProperty({ nullable: true, type: String, enum: SEVERITIES }) severity!: string | null;
  @ApiProperty({ nullable: true, type: String, enum: STATUSES }) status!: string | null;
  @ApiProperty() queryLanguage!: string;
  @ApiProperty({ nullable: true, type: String }) dialect!: string | null;
  @ApiProperty() path!: string;
  @ApiProperty({ enum: VALIDATION }) validationStatus!: string;
  @ApiProperty({ enum: ['NOT_DEPLOYED', 'PENDING', 'DEPLOYED', 'FAILED'] })
  deploymentStatus!: string;
  @ApiProperty({ type: [String] }) tactics!: string[];
  @ApiProperty({ type: [String] }) techniques!: string[];
  @ApiProperty({ nullable: true, type: String }) currentCommitSha!: string | null;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class RuleDetailDto extends RuleSummaryDto {
  @ApiProperty({ nullable: true, type: String }) description!: string | null;
  @ApiProperty({ nullable: true, type: String }) author!: string | null;
  @ApiProperty({ nullable: true, type: String }) category!: string | null;
  @ApiProperty() queryText!: string;
  @ApiProperty({ type: [String] }) platforms!: string[];
  @ApiProperty({ type: [String] }) telemetry!: string[];
  @ApiProperty({ type: [String] }) dataSources!: string[];
  @ApiProperty({ type: [String] }) tags!: string[];
  @ApiProperty({ type: [String] }) falsePositives!: string[];
  @ApiProperty({ type: [String] }) references!: string[];
  @ApiProperty({ type: [ValidationIssueDto] }) validationIssues!: ValidationIssueDto[];
  @ApiProperty({ example: { id: 'uuid', fullName: 'acme/rules' } }) repository!: {
    id: string;
    fullName: string;
  };
}

export class RuleVersionDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() commitSha!: string;
  @ApiProperty() path!: string;
  @ApiProperty({ enum: VALIDATION }) validationStatus!: string;
  @ApiProperty({ type: [ValidationIssueDto] }) validationIssues!: ValidationIssueDto[];
  @ApiProperty({ description: 'Normalised rule at this version' }) document!: unknown;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class IndexStatusDto {
  @ApiProperty({ enum: ['NEVER', 'INDEXING', 'INDEXED', 'PARTIAL', 'FAILED'] }) status!: string;
  @ApiProperty({ nullable: true, type: String }) commitSha!: string | null;
  @ApiProperty({ format: 'date-time', nullable: true, type: String }) indexedAt!: string | null;
  @ApiProperty({ nullable: true, description: 'Counts and per-file problems of the last run' })
  report!: unknown;
}

export class SearchHitDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() ruleUid!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ nullable: true, type: String }) severity!: string | null;
  @ApiProperty({ nullable: true, type: String }) status!: string | null;
  @ApiProperty() queryLanguage!: string;
  @ApiProperty() path!: string;
  @ApiProperty({ type: [String] }) tactics!: string[];
  @ApiProperty({ type: [String] }) techniques!: string[];
  @ApiProperty() validationStatus!: string;
  @ApiProperty({
    example: { id: 'uuid', tenantId: 'uuid', fullName: 'acme/rules', visibility: 'PRIVATE' },
  })
  repository!: { id: string; tenantId: string; fullName: string; visibility: string };
}
