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
import {
  CreateApiKeyDto,
  CreateServiceAccountDto,
  RotateApiKeyDto,
  UpdateServiceAccountDto,
} from './dto';
import { ServiceAccountsService } from './service-accounts.service';

const ID = new ParseUUIDPipe();

/** Service accounts are workspace-level principals; roles are granted with role assignments. */
@ApiTags('service-accounts')
@Controller('tenants/:tenantId/service-accounts')
export class ServiceAccountsController {
  constructor(private readonly accounts: ServiceAccountsService) {}

  @Get()
  @RequirePermission(Permission.SERVICE_ACCOUNT_MANAGE)
  list(@CurrentAuthz() a: AuthorizationContext, @CurrentPrincipal() p: AuthenticatedPrincipal) {
    return this.accounts.list(a, p.userId);
  }

  @Post()
  @RequirePermission(Permission.SERVICE_ACCOUNT_MANAGE)
  create(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
    @Body() dto: CreateServiceAccountDto,
  ) {
    return this.accounts.create(a, p, dto, meta);
  }

  @Get(':serviceAccountId')
  @RequirePermission(Permission.SERVICE_ACCOUNT_MANAGE)
  get(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Param('serviceAccountId', ID) id: string,
  ) {
    return this.accounts.get(a, p.userId, id);
  }

  @Patch(':serviceAccountId')
  @RequirePermission(Permission.SERVICE_ACCOUNT_MANAGE)
  update(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
    @Param('serviceAccountId', ID) id: string,
    @Body() dto: UpdateServiceAccountDto,
  ) {
    return this.accounts.update(a, p, id, dto, meta);
  }

  @Delete(':serviceAccountId')
  @RequirePermission(Permission.SERVICE_ACCOUNT_MANAGE)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse()
  async remove(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
    @Param('serviceAccountId', ID) id: string,
  ): Promise<void> {
    await this.accounts.remove(a, p, id, meta);
  }

  @Get(':serviceAccountId/api-keys')
  @RequirePermission(Permission.SERVICE_ACCOUNT_MANAGE)
  keys(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Param('serviceAccountId', ID) id: string,
  ) {
    return this.accounts.listKeys(a, p.userId, id);
  }

  /** Creates an API key; the key is returned once. */
  @Post(':serviceAccountId/api-keys')
  @RequirePermission(Permission.SERVICE_ACCOUNT_MANAGE)
  createKey(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
    @Param('serviceAccountId', ID) id: string,
    @Body() dto: CreateApiKeyDto,
  ) {
    return this.accounts.createKey(a, p, id, dto, meta);
  }

  @Post(':serviceAccountId/api-keys/:keyId/rotate')
  @RequirePermission(Permission.SERVICE_ACCOUNT_MANAGE)
  rotate(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
    @Param('serviceAccountId', ID) id: string,
    @Param('keyId', ID) keyId: string,
    @Body() dto: RotateApiKeyDto,
  ) {
    return this.accounts.rotateKey(a, p, id, keyId, dto, meta);
  }

  @Post(':serviceAccountId/api-keys/:keyId/revoke')
  @RequirePermission(Permission.SERVICE_ACCOUNT_MANAGE)
  @HttpCode(HttpStatus.OK)
  revoke(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
    @Param('serviceAccountId', ID) id: string,
    @Param('keyId', ID) keyId: string,
  ) {
    return this.accounts.revokeKey(a, p, id, keyId, meta);
  }
}
