import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Min,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
export const ENVIRONMENTS = ['PRODUCTION', 'STAGING', 'DEVELOPMENT'] as const;
export const EXECUTION_MODES = ['DIRECT', 'CONNECTOR'] as const;

export class CreateIntegrationDto {
  @ApiProperty({ example: 'Splunk production' })
  @Transform(trim)
  @IsString()
  @Length(1, 100)
  name!: string;

  @ApiProperty({ example: 'splunk' })
  @Matches(/^[a-z0-9][a-z0-9-]{0,63}$/)
  provider!: string;

  @ApiProperty({ enum: ENVIRONMENTS })
  @IsIn(ENVIRONMENTS)
  environment!: (typeof ENVIRONMENTS)[number];

  @ApiProperty({ enum: EXECUTION_MODES })
  @IsIn(EXECUTION_MODES)
  executionMode!: (typeof EXECUTION_MODES)[number];

  @ApiPropertyOptional({ format: 'uuid', description: 'Required for CONNECTOR execution' })
  @IsOptional()
  @IsUUID()
  connectorId?: string;

  @ApiProperty({
    description: 'Provider configuration (non-secret), see GET /integrations/providers',
  })
  @IsObject()
  config!: Record<string, unknown>;
}

export class UpdateIntegrationDto {
  @ApiProperty()
  @IsInt()
  @Min(1)
  version!: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(1, 100)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsObject()
  config?: Record<string, unknown>;

  @ApiPropertyOptional({ enum: ['ACTIVE', 'DISABLED'] })
  @IsOptional()
  @IsIn(['ACTIVE', 'DISABLED'])
  status?: 'ACTIVE' | 'DISABLED';
}

export class SetCredentialDto {
  @ApiProperty({ example: 'splunk_token' })
  @Matches(/^[a-z][a-z0-9_]{0,31}$/)
  kind!: string;

  @ApiProperty({ description: 'Write-only secret; never returned' })
  @IsString()
  @Length(1, 8192)
  secret!: string;
}
