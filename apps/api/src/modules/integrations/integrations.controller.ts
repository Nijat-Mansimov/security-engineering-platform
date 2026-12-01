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
  Put,
  Query,
} from '@nestjs/common';
import { ApiNoContentResponse, ApiTags } from '@nestjs/swagger';
import { Permission } from '@sep/shared-types';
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
import { CreateIntegrationDto, SetCredentialDto, UpdateIntegrationDto } from './dto';
import { IntegrationsService } from './integrations.service';

const ORG = { organization: 'organizationId' } as const;
const ID = new ParseUUIDPipe();

@ApiTags('integrations')
@Controller('integrations')
export class IntegrationProvidersController {
  constructor(private readonly integrations: IntegrationsService) {}

  /** Registered providers, their capabilities, dialects and configuration schema. */
  @Get('providers')
  @Authenticated()
  providers() {
    return this.integrations.providers();
  }
}

@ApiTags('integrations')
@Controller('tenants/:tenantId/organizations/:organizationId/integrations')
export class IntegrationsController {
  constructor(private readonly integrations: IntegrationsService) {}

  @Get()
  @RequirePermission(Permission.INTEGRATION_READ, ORG)
  list(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Query() q: PaginationQueryDto,
  ) {
    return this.integrations.list(a, p.userId, q);
  }

  @Post()
  @RequirePermission(Permission.INTEGRATION_MANAGE, ORG)
  create(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
    @Body() dto: CreateIntegrationDto,
  ) {
    return this.integrations.create(a, p, dto, meta);
  }

  @Get(':integrationId')
  @RequirePermission(Permission.INTEGRATION_READ, ORG)
  get(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Param('integrationId', ID) id: string,
  ) {
    return this.integrations.get(a, p.userId, id);
  }

  @Patch(':integrationId')
  @RequirePermission(Permission.INTEGRATION_MANAGE, ORG)
  update(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
    @Param('integrationId', ID) id: string,
    @Body() dto: UpdateIntegrationDto,
  ) {
    return this.integrations.update(a, p, id, dto, meta);
  }

  @Delete(':integrationId')
  @RequirePermission(Permission.INTEGRATION_MANAGE, ORG)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse()
  async remove(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
    @Param('integrationId', ID) id: string,
  ): Promise<void> {
    await this.integrations.remove(a, p, id, meta);
  }

  /** Sets or rotates the vendor credential (write-only; DIRECT integrations only). */
  @Put(':integrationId/credential')
  @RequirePermission(Permission.INTEGRATION_MANAGE, ORG)
  setCredential(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
    @Param('integrationId', ID) id: string,
    @Body() dto: SetCredentialDto,
  ) {
    return this.integrations.setCredential(a, p, id, dto, meta);
  }

  @Delete(':integrationId/credential')
  @RequirePermission(Permission.INTEGRATION_MANAGE, ORG)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse()
  async deleteCredential(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
    @Param('integrationId', ID) id: string,
  ): Promise<void> {
    await this.integrations.deleteCredential(a, p, id, meta);
  }

  /** Queues a connection test; the result appears in health and events. */
  @Post(':integrationId/health-check')
  @RequirePermission(Permission.INTEGRATION_MANAGE, ORG)
  @HttpCode(HttpStatus.ACCEPTED)
  healthCheck(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
    @Param('integrationId', ID) id: string,
  ) {
    return this.integrations.healthCheck(a, p, id, meta);
  }

  @Get(':integrationId/events')
  @RequirePermission(Permission.INTEGRATION_READ, ORG)
  events(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Param('integrationId', ID) id: string,
    @Query() q: PaginationQueryDto,
  ) {
    return this.integrations.events(a, p.userId, id, q);
  }
}
