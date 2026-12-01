import {
  ArgumentsHost,
  Body,
  Catch,
  Controller,
  Delete,
  ExceptionFilter,
  Get,
  Headers,
  HttpCode,
  HttpException,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Res,
  UseFilters,
} from '@nestjs/common';
import { ApiExcludeController, ApiNoContentResponse, ApiTags } from '@nestjs/swagger';
import { Permission } from '@sep/shared-types';
import type { FastifyReply } from 'fastify';
import { Authenticated, Public, RequirePermission } from '../../common/auth/auth.decorators';
import {
  CurrentAuthz,
  CurrentPrincipal,
  CurrentRequestMeta,
  type AuthenticatedPrincipal,
  type AuthorizationContext,
  type RequestMeta,
} from '../../common/auth/principal';
import { CreateScimTokenDto, UpdateSecurityPolicyDto, UpsertSsoConnectionDto } from './dto';
import { EnterpriseIdentityService } from './enterprise-identity.service';
import { SCIM_SCHEMA_ERROR, ScimService } from './scim.service';

@ApiTags('enterprise-identity')
@Controller('tenants/:tenantId')
export class EnterpriseIdentityController {
  constructor(private readonly identity: EnterpriseIdentityService) {}

  @Get('sso-connection')
  @RequirePermission(Permission.TENANT_SSO_MANAGE)
  getSso(@CurrentAuthz() a: AuthorizationContext, @CurrentPrincipal() p: AuthenticatedPrincipal) {
    return this.identity.getSso(a, p.userId);
  }

  /** Creates or updates the tenant's SAML connection (brokered by the IdP). */
  @Put('sso-connection')
  @RequirePermission(Permission.TENANT_SSO_MANAGE)
  putSso(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
    @Body() dto: UpsertSsoConnectionDto,
  ) {
    return this.identity.upsertSso(a, p, dto, meta);
  }

  @Delete('sso-connection')
  @RequirePermission(Permission.TENANT_SSO_MANAGE)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse()
  async deleteSso(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
  ): Promise<void> {
    await this.identity.deleteSso(a, p, meta);
  }

  @Get('security-policy')
  @RequirePermission(Permission.TENANT_SECURITY_MANAGE)
  getPolicy(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
  ) {
    return this.identity.getSecurityPolicy(a, p.userId);
  }

  @Put('security-policy')
  @RequirePermission(Permission.TENANT_SECURITY_MANAGE)
  putPolicy(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
    @Body() dto: UpdateSecurityPolicyDto,
  ) {
    return this.identity.updateSecurityPolicy(a, p, dto, meta);
  }

  @Get('scim-tokens')
  @RequirePermission(Permission.TENANT_SCIM_MANAGE)
  scimTokens(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
  ) {
    return this.identity.listScimTokens(a, p.userId);
  }

  /** SCIM bearer token for the customer's directory (shown once). */
  @Post('scim-tokens')
  @RequirePermission(Permission.TENANT_SCIM_MANAGE)
  createScimToken(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
    @Body() dto: CreateScimTokenDto,
  ) {
    return this.identity.createScimToken(a, p, dto, meta);
  }

  @Post('scim-tokens/:tokenId/revoke')
  @RequirePermission(Permission.TENANT_SCIM_MANAGE)
  @HttpCode(HttpStatus.OK)
  revokeScimToken(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
    @Param('tokenId', new ParseUUIDPipe()) id: string,
  ) {
    return this.identity.revokeScimToken(a, p, id, meta);
  }
}

@ApiTags('users')
@Controller('users/me/sessions')
export class SessionsController {
  constructor(private readonly identity: EnterpriseIdentityService) {}

  @Get()
  @Authenticated()
  list(@CurrentPrincipal() p: AuthenticatedPrincipal) {
    return this.identity.listSessions(p.userId);
  }

  /** Signs the user out everywhere: tokens issued before now are rejected. */
  @Post('revoke')
  @Authenticated()
  @HttpCode(HttpStatus.OK)
  revoke(@CurrentPrincipal() p: AuthenticatedPrincipal, @CurrentRequestMeta() meta: RequestMeta) {
    return this.identity.revokeSessions(p.userId, p.userId, null, meta);
  }
}

/** Renders every error of the SCIM endpoints in RFC 7644 format. */
@Catch()
export class ScimExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const reply = host.switchToHttp().getResponse<FastifyReply>();
    let status = 500;
    let body: Record<string, unknown> = {
      schemas: [SCIM_SCHEMA_ERROR],
      status: '500',
      detail: 'Internal error',
    };
    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const response = exception.getResponse();
      if (typeof response === 'object' && response && 'schemas' in response)
        body = response as Record<string, unknown>;
      else
        body = {
          schemas: [SCIM_SCHEMA_ERROR],
          status: String(status),
          detail: status === 400 ? 'Invalid request' : exception.message,
        };
    }
    void reply.status(status).header('content-type', 'application/scim+json').send(body);
  }
}

const json = (reply: FastifyReply) => void reply.header('content-type', 'application/scim+json');

/**
 * SCIM 2.0 service provider (ADR-0018). Authenticated by per-tenant SCIM
 * tokens in the service (not by user tokens), hence `@Public()` at the guard level.
 */
@ApiExcludeController()
@Controller('scim/v2')
@Public()
@UseFilters(ScimExceptionFilter)
export class ScimController {
  constructor(private readonly scim: ScimService) {}

  @Get('ServiceProviderConfig')
  async config(
    @Headers('authorization') auth: string | undefined,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    await this.scim.authenticate(auth);
    json(reply);
    return {
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig'],
      patch: { supported: true },
      bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
      filter: { supported: true, maxResults: 200 },
      changePassword: { supported: false },
      sort: { supported: false },
      etag: { supported: false },
      authenticationSchemes: [
        { type: 'oauthbearertoken', name: 'Bearer token', description: 'Tenant SCIM token' },
      ],
    };
  }

  @Get('ResourceTypes')
  async resourceTypes(
    @Headers('authorization') auth: string | undefined,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    await this.scim.authenticate(auth);
    json(reply);
    return {
      schemas: ['urn:ietf:params:scim:api:messages:2.0:ListResponse'],
      totalResults: 2,
      Resources: [
        {
          schemas: ['urn:ietf:params:scim:schemas:core:2.0:ResourceType'],
          id: 'User',
          name: 'User',
          endpoint: '/Users',
          schema: 'urn:ietf:params:scim:schemas:core:2.0:User',
        },
        {
          schemas: ['urn:ietf:params:scim:schemas:core:2.0:ResourceType'],
          id: 'Group',
          name: 'Group',
          endpoint: '/Groups',
          schema: 'urn:ietf:params:scim:schemas:core:2.0:Group',
        },
      ],
    };
  }

  @Get('Users')
  async listUsers(
    @Headers('authorization') auth: string | undefined,
    @Query('filter') filter: string | undefined,
    @Query('startIndex') startIndex: string | undefined,
    @Query('count') count: string | undefined,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const ctx = await this.scim.authenticate(auth);
    json(reply);
    const start = Math.max(1, Number.parseInt(startIndex ?? '1', 10) || 1);
    const size = Math.min(200, Math.max(0, Number.parseInt(count ?? '100', 10) || 100));
    return this.scim.listUsers(ctx, filter, start, size);
  }

  @Get('Users/:id')
  async getUser(
    @Headers('authorization') auth: string | undefined,
    @Param('id') id: string,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const ctx = await this.scim.authenticate(auth);
    json(reply);
    return this.scim.getUser(ctx, id);
  }

  @Post('Users')
  @HttpCode(HttpStatus.CREATED)
  async createUser(
    @Headers('authorization') auth: string | undefined,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const ctx = await this.scim.authenticate(auth);
    json(reply);
    return this.scim.createUser(ctx, body);
  }

  @Put('Users/:id')
  async replaceUser(
    @Headers('authorization') auth: string | undefined,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const ctx = await this.scim.authenticate(auth);
    json(reply);
    return this.scim.replaceUser(ctx, id, body);
  }

  @Patch('Users/:id')
  async patchUser(
    @Headers('authorization') auth: string | undefined,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const ctx = await this.scim.authenticate(auth);
    json(reply);
    return this.scim.patchUser(ctx, id, body);
  }

  @Delete('Users/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteUser(
    @Headers('authorization') auth: string | undefined,
    @Param('id') id: string,
  ): Promise<void> {
    const ctx = await this.scim.authenticate(auth);
    await this.scim.deleteUser(ctx, id);
  }

  @Get('Groups')
  async listGroups(
    @Headers('authorization') auth: string | undefined,
    @Query('filter') filter: string | undefined,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const ctx = await this.scim.authenticate(auth);
    json(reply);
    return this.scim.listGroups(ctx, filter);
  }

  @Get('Groups/:id')
  async getGroup(
    @Headers('authorization') auth: string | undefined,
    @Param('id') id: string,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const ctx = await this.scim.authenticate(auth);
    json(reply);
    return this.scim.getGroup(ctx, id);
  }

  @Post('Groups')
  @HttpCode(HttpStatus.CREATED)
  async createGroup(
    @Headers('authorization') auth: string | undefined,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const ctx = await this.scim.authenticate(auth);
    json(reply);
    return this.scim.createGroup(ctx, body);
  }

  @Patch('Groups/:id')
  async patchGroup(
    @Headers('authorization') auth: string | undefined,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const ctx = await this.scim.authenticate(auth);
    json(reply);
    return this.scim.patchGroup(ctx, id, body);
  }

  @Delete('Groups/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteGroup(
    @Headers('authorization') auth: string | undefined,
    @Param('id') id: string,
  ): Promise<void> {
    const ctx = await this.scim.authenticate(auth);
    await this.scim.deleteGroup(ctx, id);
  }
}
