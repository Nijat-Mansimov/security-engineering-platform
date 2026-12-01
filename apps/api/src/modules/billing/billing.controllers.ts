import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Permission } from '@sep/shared-types';
import type { FastifyRequest } from 'fastify';
import { Authenticated, Public, RequirePermission } from '../../common/auth/auth.decorators';
import {
  CurrentAuthz,
  CurrentPrincipal,
  CurrentRequestMeta,
  type AuthenticatedPrincipal,
  type AuthorizationContext,
  type RequestMeta,
} from '../../common/auth/principal';
import { BillingService } from './billing.service';
import { ChangePlanDto } from './dto';

@ApiTags('subscriptions')
@Controller('plans')
export class PlansController {
  constructor(private readonly billing: BillingService) {}

  /** Public plan catalogue (data, not code). */
  @Get()
  @Authenticated()
  list() {
    return this.billing.plans();
  }
}

@ApiTags('subscriptions')
@Controller('tenants/:tenantId')
export class SubscriptionController {
  constructor(private readonly billing: BillingService) {}

  /** Subscription, effective plan and entitlements. */
  @Get('subscription')
  @RequirePermission(Permission.SUBSCRIPTION_READ)
  overview(@CurrentAuthz() a: AuthorizationContext, @CurrentPrincipal() p: AuthenticatedPrincipal) {
    return this.billing.overview(a, p.userId);
  }

  /** Current-period usage against every limit. */
  @Get('usage')
  @RequirePermission(Permission.SUBSCRIPTION_READ)
  usage(@CurrentAuthz() a: AuthorizationContext, @CurrentPrincipal() p: AuthenticatedPrincipal) {
    return this.billing.usage(a, p.userId);
  }

  /** Requests a plan change (checkout URL or operator approval, depending on the provider). */
  @Post('subscription/plan-change')
  @RequirePermission(Permission.TENANT_BILLING_MANAGE)
  @HttpCode(HttpStatus.ACCEPTED)
  change(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
    @Body() dto: ChangePlanDto,
  ) {
    return this.billing.changePlan(a, p, dto.planKey, meta);
  }

  @Post('subscription/cancel')
  @RequirePermission(Permission.TENANT_BILLING_MANAGE)
  @HttpCode(HttpStatus.OK)
  cancel(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
  ) {
    return this.billing.setCancel(a, p, true, meta);
  }

  @Post('subscription/resume')
  @RequirePermission(Permission.TENANT_BILLING_MANAGE)
  @HttpCode(HttpStatus.OK)
  resume(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
  ) {
    return this.billing.setCancel(a, p, false, meta);
  }
}

/** Inbound billing-provider webhooks: authenticated by the provider signature over the raw body. */
@ApiTags('subscriptions')
@Controller('billing/webhooks')
export class BillingWebhookController {
  constructor(private readonly billing: BillingService) {}

  @Post(':provider')
  @Public()
  @HttpCode(HttpStatus.OK)
  receive(
    @Param('provider') provider: string,
    @Req() request: FastifyRequest & { rawBody?: Buffer },
  ) {
    const headers: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(request.headers))
      headers[k] = typeof v === 'string' ? v : undefined;
    return this.billing.handleWebhook(provider, headers, request.rawBody ?? Buffer.alloc(0));
  }
}
