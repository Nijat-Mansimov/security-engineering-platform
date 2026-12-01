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
import { CreateWebhookDto, UpdateWebhookDto } from './dto';
import { WebhooksService } from './webhooks.service';

const ORG = { organization: 'organizationId' } as const;

@ApiTags('webhooks')
@Controller('tenants/:tenantId/organizations/:organizationId/webhooks')
export class WebhooksController {
  constructor(private readonly webhooks: WebhooksService) {}

  @Get()
  @RequirePermission(Permission.WEBHOOK_READ, ORG)
  list(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Query() q: PaginationQueryDto,
  ) {
    return this.webhooks.list(a, p.userId, q);
  }

  /** Creates a subscription. The signing secret is returned once. */
  @Post()
  @RequirePermission(Permission.WEBHOOK_MANAGE, ORG)
  create(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
    @Body() dto: CreateWebhookDto,
  ) {
    return this.webhooks.create(a, p, dto, meta);
  }

  @Get(':webhookId')
  @RequirePermission(Permission.WEBHOOK_READ, ORG)
  get(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Param('webhookId', new ParseUUIDPipe()) id: string,
  ) {
    return this.webhooks.get(a, p.userId, id);
  }

  @Patch(':webhookId')
  @RequirePermission(Permission.WEBHOOK_MANAGE, ORG)
  update(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
    @Param('webhookId', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateWebhookDto,
  ) {
    return this.webhooks.update(a, p, id, dto, meta);
  }

  @Delete(':webhookId')
  @RequirePermission(Permission.WEBHOOK_MANAGE, ORG)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse()
  async remove(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
    @Param('webhookId', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.webhooks.remove(a, p, id, meta);
  }

  /** Replaces the signing secret; the new secret is returned once. */
  @Post(':webhookId/rotate-secret')
  @RequirePermission(Permission.WEBHOOK_MANAGE, ORG)
  @HttpCode(HttpStatus.OK)
  rotate(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
    @Param('webhookId', new ParseUUIDPipe()) id: string,
  ) {
    return this.webhooks.rotateSecret(a, p, id, meta);
  }

  /** Sends a `webhook.ping` event to this subscription (asynchronous). */
  @Post(':webhookId/ping')
  @RequirePermission(Permission.WEBHOOK_MANAGE, ORG)
  @HttpCode(HttpStatus.ACCEPTED)
  ping(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
    @Param('webhookId', new ParseUUIDPipe()) id: string,
  ) {
    return this.webhooks.ping(a, p.userId, id, meta);
  }

  @Get(':webhookId/deliveries')
  @RequirePermission(Permission.WEBHOOK_READ, ORG)
  deliveries(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Param('webhookId', new ParseUUIDPipe()) id: string,
    @Query() q: PaginationQueryDto,
  ) {
    return this.webhooks.deliveries(a, p.userId, id, q);
  }
}
