import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { PaginationQueryDto } from '../../common/pagination/pagination';

export class UpsertDeploymentPolicyDto {
  @ApiPropertyOptional({ description: 'Current version; required when a policy exists' })
  @IsOptional()
  @IsInt()
  @Min(1)
  version?: number;

  @ApiProperty({ minimum: 1, maximum: 5 })
  @IsInt()
  @Min(1)
  @Max(5)
  productionApprovals!: number;

  @ApiProperty({ minimum: 0, maximum: 5 })
  @IsInt()
  @Min(0)
  @Max(5)
  nonProductionApprovals!: number;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  allowSelfApprovalNonProduction?: boolean;

  @ApiPropertyOptional({
    default: false,
    description: 'Allow rules whose validation status is WARNING',
  })
  @IsOptional()
  @IsBoolean()
  allowWarningRules?: boolean;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  deploymentsEnabled?: boolean;
}

export class CreateDeploymentDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  integrationId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  repositoryId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  ruleId!: string;

  @ApiPropertyOptional({ enum: ['DEPLOY', 'UNDEPLOY'], default: 'DEPLOY' })
  @IsOptional()
  @IsIn(['DEPLOY', 'UNDEPLOY'])
  action?: 'DEPLOY' | 'UNDEPLOY';
}

export class DecisionDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  comment?: string;
}

const STATUSES = [
  'PENDING_APPROVAL',
  'QUEUED',
  'RUNNING',
  'SUCCEEDED',
  'FAILED',
  'REJECTED',
  'CANCELLED',
];

export class DeploymentListQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: STATUSES })
  @IsOptional()
  @IsIn(STATUSES)
  status?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  integrationId?: string;
}
