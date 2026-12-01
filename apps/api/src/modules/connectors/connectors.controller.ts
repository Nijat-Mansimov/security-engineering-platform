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
import { ApiNoContentResponse, ApiTags } from '@nestjs/swagger';
import { Permission } from '@sep/shared-types';
import { RequirePermission } from '../../common/auth/auth.decorators';
import {
  CurrentAuthz,
  CurrentPrincipal,
  CurrentRequestMeta,
  type AuthenticatedPrincipal,
  type AuthorizationContext,
  type RequestMeta,
} from '../../common/auth/principal';
import { PaginationQueryDto } from '../../common/pagination/pagination';
import { ConnectorsService } from './connectors.service';
import { CreateConnectorDto, CreateEnrollmentTokenDto, UpdateConnectorDto } from './dto';

const ORG = { organization: 'organizationId' } as const;
const ID = new ParseUUIDPipe();

@ApiTags('connectors')
@Controller('tenants/:tenantId/organizations/:organizationId/connectors')
export class ConnectorsController {
  constructor(private readonly connectors: ConnectorsService) {}

  @Get()
  @RequirePermission(Permission.CONNECTOR_READ, ORG)
  list(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Query() q: PaginationQueryDto,
  ) {
    return this.connectors.list(a, p.userId, q);
  }

  @Post()
  @RequirePermission(Permission.CONNECTOR_MANAGE, ORG)
  create(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
    @Body() dto: CreateConnectorDto,
  ) {
    return this.connectors.create(a, p, dto, meta);
  }

  /** Connector with its instances and health. */
  @Get(':connectorId')
  @RequirePermission(Permission.CONNECTOR_READ, ORG)
  get(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Param('connectorId', ID) id: string,
  ) {
    return this.connectors.get(a, p.userId, id);
  }

  @Patch(':connectorId')
  @RequirePermission(Permission.CONNECTOR_MANAGE, ORG)
  update(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
    @Param('connectorId', ID) id: string,
    @Body() dto: UpdateConnectorDto,
  ) {
    return this.connectors.update(a, p, id, dto, meta);
  }

  @Delete(':connectorId')
  @RequirePermission(Permission.CONNECTOR_MANAGE, ORG)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse()
  async remove(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
    @Param('connectorId', ID) id: string,
  ): Promise<void> {
    await this.connectors.remove(a, p, id, meta);
  }

  /** Single-use enrollment token for a new agent instance (shown once). */
  @Post(':connectorId/enrollment-tokens')
  @RequirePermission(Permission.CONNECTOR_MANAGE, ORG)
  enrollmentToken(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
    @Param('connectorId', ID) id: string,
    @Body() dto: CreateEnrollmentTokenDto,
  ) {
    return this.connectors.createEnrollmentToken(a, p, id, dto, meta);
  }

  /** Revokes an instance: its certificate is rejected from the next request on. */
  @Post(':connectorId/instances/:instanceId/revoke')
  @RequirePermission(Permission.CONNECTOR_MANAGE, ORG)
  @HttpCode(HttpStatus.OK)
  revoke(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
    @Param('connectorId', ID) id: string,
    @Param('instanceId', ID) instanceId: string,
  ) {
    return this.connectors.revokeInstance(a, p, id, instanceId, meta);
  }

  @Get(':connectorId/jobs')
  @RequirePermission(Permission.CONNECTOR_READ, ORG)
  jobs(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Param('connectorId', ID) id: string,
    @Query() q: PaginationQueryDto,
  ) {
    return this.connectors.jobs(a, p.userId, id, q);
  }
}
