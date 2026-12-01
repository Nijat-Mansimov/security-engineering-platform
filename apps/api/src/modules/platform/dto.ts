import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsIn,
  IsInt,
  IsISO8601,
  IsObject,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  Min,
  MaxLength,
} from 'class-validator';

export class SetPlanEntitlementsDto {
  @ApiProperty({
    example: { 'seats.max': 10 },
    description: 'Feature key → value (-1 = unlimited, booleans 0/1)',
  })
  @IsObject()
  entitlements!: Record<string, number>;
}

export class SetSubscriptionDto {
  @ApiProperty({ example: 'enterprise' })
  @Matches(/^[a-z][a-z0-9-]{1,63}$/)
  planKey!: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 1100, default: 30 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1100)
  periodDays?: number;

  @ApiPropertyOptional({ maxLength: 255 })
  @IsOptional()
  @Matches(/^[A-Za-z0-9_.:-]{1,255}$/)
  providerSubscriptionRef?: string;

  @ApiPropertyOptional({ enum: ['ACTIVE', 'PAST_DUE'] })
  @IsOptional()
  @IsIn(['ACTIVE', 'PAST_DUE'])
  status?: 'ACTIVE' | 'PAST_DUE';
}

export class SetOverrideDto {
  @ApiProperty({ description: '-1 = unlimited, booleans 0/1' })
  @IsInt()
  @Min(-1)
  value!: number;

  @ApiProperty()
  @IsString()
  @Length(1, 500)
  reason!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  contractRef?: string;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsISO8601()
  expiresAt?: string;
}

export class RegisterGitInstanceDto {
  @ApiProperty({ example: 'acme-forgejo' })
  @Matches(/^[a-z0-9][a-z0-9-]{1,62}$/)
  name!: string;

  @ApiProperty({ example: 'https://git.acme.internal' })
  @Matches(/^https?:\/\/[A-Za-z0-9.-]+(:\d+)?\/?$/)
  baseUrl!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Matches(/^[A-Za-z0-9.-]{1,255}$/)
  sshHost?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(65535)
  sshPort?: number;

  @ApiProperty()
  @Matches(/^[A-Za-z0-9_.-]{1,40}$/)
  adminUsername!: string;

  @ApiPropertyOptional({ description: 'Access token (preferred) or password' })
  @IsOptional()
  @IsString()
  @Length(8, 512)
  adminToken?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(8, 512)
  adminPassword?: string;
}

export class AssignGitInstanceDto {
  @ApiProperty({ example: 'acme-forgejo' })
  @Matches(/^[a-z0-9][a-z0-9-]{1,62}$/)
  instanceName!: string;
}
