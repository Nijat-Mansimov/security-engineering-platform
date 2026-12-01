import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { PaginationQueryDto } from '../../../common/pagination/pagination';

/** platform:language[@version] — same rule as the converter's DialectId and the DB CHECK. */
export const DIALECT_PATTERN =
  /^[a-z0-9][a-z0-9_-]{0,63}:[a-z0-9][a-z0-9_-]{0,63}(@[A-Za-z0-9][A-Za-z0-9._-]{0,31})?$/;
export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const NATIVE_NAME = /^[A-Za-z_][A-Za-z0-9_.:-]{0,127}$/;
const SOURCE_ID = /^[a-z][a-z0-9_.]{0,63}$/;
const CANONICAL = /^[a-z][a-z0-9_.]{0,127}$/;
export const MODES = ['strict', 'assisted', 'best_effort'] as const;
const STATUSES = ['QUEUED', 'RUNNING', 'SUCCEEDED', 'SUCCEEDED_WITH_WARNINGS', 'FAILED'];
const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class ConversionOptionsDto {
  @ApiPropertyOptional({
    description: 'XQL input only: tenant case-sensitivity setting when the query has no config',
  })
  @IsOptional()
  @IsBoolean()
  xqlCaseSensitive?: boolean;
}

export class RuleSourceDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  repositoryId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  ruleId!: string;
}

export class CreateConversionDto {
  @ApiPropertyOptional({
    example: 'microsoft-sentinel:kql',
    description: 'Required with "query"; taken from the rule otherwise',
  })
  @IsOptional()
  @Matches(DIALECT_PATTERN)
  sourceDialect?: string;

  @ApiProperty({ example: 'splunk:spl' })
  @Matches(DIALECT_PATTERN)
  targetDialect!: string;

  @ApiPropertyOptional({ description: 'Query text (exactly one of query or rule)' })
  @IsOptional()
  @IsString()
  @Length(1, 65_536)
  query?: string;

  @ApiPropertyOptional({ type: RuleSourceDto, description: 'Convert a stored detection rule' })
  @IsOptional()
  @ValidateNested()
  @Type(() => RuleSourceDto)
  rule?: RuleSourceDto;

  @ApiPropertyOptional({ enum: MODES, default: 'strict' })
  @IsOptional()
  @IsIn(MODES)
  mode?: (typeof MODES)[number];

  @ApiPropertyOptional({ format: 'uuid', description: 'Field mapping set of this organization' })
  @IsOptional()
  @IsUUID()
  fieldMappingSetId?: string;

  @ApiPropertyOptional({ type: ConversionOptionsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => ConversionOptionsDto)
  options?: ConversionOptionsDto;
}

export class ValidateQueryDto {
  @ApiProperty({ example: 'cortex-xsiam:xql' })
  @Matches(DIALECT_PATTERN)
  dialect!: string;

  @ApiProperty()
  @IsString()
  @Length(1, 65_536)
  query!: string;

  @ApiPropertyOptional({ type: ConversionOptionsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => ConversionOptionsDto)
  options?: ConversionOptionsDto;
}

export class ConversionListQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: STATUSES })
  @IsOptional()
  @IsIn(STATUSES)
  status?: string;
}

// ------------------------------------------------------------ field mappings

export class FieldEntryDto {
  @ApiProperty({ example: 'splunk:spl' })
  @Matches(DIALECT_PATTERN)
  dialect!: string;

  @ApiProperty({ example: 'edr.process' })
  @Matches(SOURCE_ID)
  source!: string;

  @ApiProperty({ example: 'process.name' })
  @Matches(CANONICAL)
  canonical!: string;

  @ApiProperty({ example: 'Image' })
  @Matches(NATIVE_NAME)
  native!: string;
}

export class PredicateDto {
  @ApiProperty({ example: 'index' })
  @Matches(NATIVE_NAME)
  field!: string;

  @ApiProperty({ example: 'sysmon' })
  @IsString()
  @Length(1, 256)
  value!: string;

  @ApiPropertyOptional({ enum: ['string', 'enum', 'number'] })
  @IsOptional()
  @IsIn(['string', 'enum', 'number'])
  kind?: 'string' | 'enum' | 'number';
}

export class ContainerDto {
  @ApiPropertyOptional({ enum: ['dataset', 'preset', 'table'], nullable: true })
  @IsOptional()
  @IsIn(['dataset', 'preset', 'table'])
  kind?: 'dataset' | 'preset' | 'table';

  @ApiPropertyOptional({ example: 'DeviceProcessEvents' })
  @IsOptional()
  @Matches(NATIVE_NAME)
  name?: string;
}

export class SourceEntryDto {
  @ApiProperty()
  @Matches(DIALECT_PATTERN)
  dialect!: string;

  @ApiProperty()
  @Matches(SOURCE_ID)
  source!: string;

  @ApiPropertyOptional({ type: ContainerDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => ContainerDto)
  container?: ContainerDto;

  @ApiProperty({ type: [PredicateDto] })
  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => PredicateDto)
  predicates!: PredicateDto[];
}

export class CreateFieldMappingSetDto {
  @ApiProperty({ example: 'Sysmon in Splunk' })
  @Transform(trim)
  @IsString()
  @Length(1, 100)
  @Matches(/^[\p{L}\p{N} ._()-]+$/u)
  name!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @ApiProperty({ type: [FieldEntryDto] })
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => FieldEntryDto)
  fields!: FieldEntryDto[];

  @ApiProperty({ type: [SourceEntryDto] })
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => SourceEntryDto)
  sources!: SourceEntryDto[];
}

export class UpdateFieldMappingSetDto extends CreateFieldMappingSetDto {
  @ApiProperty({ description: 'Current version (optimistic concurrency)' })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  version!: number;
}
