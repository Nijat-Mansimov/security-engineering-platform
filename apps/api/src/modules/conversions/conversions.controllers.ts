import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import { ApiAcceptedResponse, ApiHeader, ApiNoContentResponse, ApiTags } from '@nestjs/swagger';
import { ErrorCode, Permission } from '@sep/shared-types';
import type { FastifyReply } from 'fastify';
import { Authenticated, RequirePermission } from '../../common/auth/auth.decorators';
import {
  CurrentAuthz,
  CurrentPrincipal,
  CurrentRequestMeta,
  type AuthenticatedPrincipal,
  type AuthorizationContext,
  type RequestMeta,
} from '../../common/auth/principal';
import { PaginationQueryDto } from '../../common/pagination/pagination';
import { ConversionsService } from './conversions.service';
import {
  ConversionListQueryDto,
  CreateConversionDto,
  CreateFieldMappingSetDto,
  IDEMPOTENCY_KEY_PATTERN,
  UpdateFieldMappingSetDto,
  ValidateQueryDto,
} from './dto/conversions.dto';
import { FieldMappingsService } from './field-mappings.service';

const ORG = { organization: 'organizationId' } as const;

@ApiTags('conversions')
@Controller('tenants/:tenantId/organizations/:organizationId/conversions')
export class ConversionsController {
  constructor(private readonly conversions: ConversionsService) {}

  /** Queues a conversion (asynchronous). Poll GET …/conversions/{id} for the result. */
  @Post()
  @RequirePermission(Permission.CONVERSION_CREATE, ORG)
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiAcceptedResponse()
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Retrying with the same key and body returns the original conversion',
  })
  async create(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
    @Body() dto: CreateConversionDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    if (idempotencyKey !== undefined && !IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
      throw new BadRequestException({
        code: ErrorCode.VALIDATION_FAILED,
        message: 'Idempotency-Key must be 1-128 characters of [A-Za-z0-9._:-]',
      });
    }
    const { conversion, replayed } = await this.conversions.create(a, p, dto, idempotencyKey, meta);
    if (replayed) void reply.header('idempotent-replayed', 'true');
    return conversion;
  }

  @Get()
  @RequirePermission(Permission.CONVERSION_READ, ORG)
  list(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Query() q: ConversionListQueryDto,
  ) {
    return this.conversions.list(a, p.userId, q);
  }

  /** Synchronous syntax/subset validation of one query (no conversion, nothing stored). */
  @Post('validate-query')
  @RequirePermission(Permission.CONVERSION_CREATE, ORG)
  @HttpCode(HttpStatus.OK)
  validateQuery(@Body() dto: ValidateQueryDto, @CurrentRequestMeta() meta: RequestMeta) {
    return this.conversions.validateQuery(dto, meta.requestId);
  }

  @Get(':conversionId')
  @RequirePermission(Permission.CONVERSION_READ, ORG)
  get(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Param('conversionId', new ParseUUIDPipe()) id: string,
  ) {
    return this.conversions.get(a, p.userId, id);
  }
}

@ApiTags('conversions')
@Controller('tenants/:tenantId/organizations/:organizationId/field-mappings')
export class FieldMappingsController {
  constructor(private readonly mappings: FieldMappingsService) {}

  @Get()
  @RequirePermission(Permission.CONVERSION_READ, ORG)
  list(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Query() q: PaginationQueryDto,
  ) {
    return this.mappings.list(a, p.userId, q);
  }

  @Post()
  @RequirePermission(Permission.FIELD_MAPPING_MANAGE, ORG)
  create(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
    @Body() dto: CreateFieldMappingSetDto,
  ) {
    return this.mappings.create(a, p, dto, meta);
  }

  @Get(':mappingId')
  @RequirePermission(Permission.CONVERSION_READ, ORG)
  get(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Param('mappingId', new ParseUUIDPipe()) id: string,
  ) {
    return this.mappings.get(a, p.userId, id);
  }

  @Put(':mappingId')
  @RequirePermission(Permission.FIELD_MAPPING_MANAGE, ORG)
  update(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
    @Param('mappingId', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateFieldMappingSetDto,
  ) {
    return this.mappings.update(a, p, id, dto, meta);
  }

  @Delete(':mappingId')
  @RequirePermission(Permission.FIELD_MAPPING_MANAGE, ORG)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse()
  async remove(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
    @Param('mappingId', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.mappings.remove(a, p, id, meta);
  }
}

@ApiTags('conversions')
@Controller('conversions')
export class ConverterCatalogController {
  constructor(private readonly conversions: ConversionsService) {}

  /** Dialects and modes supported by the converter. */
  @Get('dialects')
  @Authenticated()
  dialects(@CurrentRequestMeta() meta: RequestMeta) {
    return this.conversions.dialects(meta.requestId);
  }
}
