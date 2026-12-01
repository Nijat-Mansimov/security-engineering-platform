import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiNoContentResponse, ApiTags } from '@nestjs/swagger';
import { RequirePlatformOperator } from '../../common/auth/auth.decorators';
import {
  CurrentPrincipal,
  CurrentRequestMeta,
  type AuthenticatedPrincipal,
  type RequestMeta,
} from '../../common/auth/principal';
import {
  AssignGitInstanceDto,
  RegisterGitInstanceDto,
  SetOverrideDto,
  SetPlanEntitlementsDto,
  SetSubscriptionDto,
} from './dto';
import { PlatformService } from './platform.service';

/** Platform staff API (ADR-0017, ADR-0019). Every route requires a platform operator. */
@ApiTags('platform')
@Controller('platform')
@RequirePlatformOperator()
export class PlatformController {
  constructor(private readonly platform: PlatformService) {}

  @Get('plans')
  plans() {
    return this.platform.plans();
  }

  @Put('plans/:planKey/entitlements')
  setEntitlements(@Param('planKey') planKey: string, @Body() dto: SetPlanEntitlementsDto) {
    return this.platform.setPlanEntitlements(planKey, dto.entitlements);
  }

  @Get('tenants')
  lookup(@Query('slug') slug: string) {
    return this.platform.lookupTenant(String(slug ?? ''));
  }

  @Get('tenants/:tenantId/subscription')
  subscription(@Param('tenantId') tenantId: string, @CurrentPrincipal() p: AuthenticatedPrincipal) {
    return this.platform.tenantSubscription(tenantId, p);
  }

  @Post('tenants/:tenantId/subscription')
  @HttpCode(HttpStatus.OK)
  setSubscription(
    @Param('tenantId') tenantId: string,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
    @Body() dto: SetSubscriptionDto,
  ) {
    return this.platform.setSubscription(tenantId, p, dto, meta);
  }

  @Put('tenants/:tenantId/entitlement-overrides/:featureKey')
  setOverride(
    @Param('tenantId') tenantId: string,
    @Param('featureKey') featureKey: string,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
    @Body() dto: SetOverrideDto,
  ) {
    return this.platform.setOverride(tenantId, featureKey, p, dto, meta);
  }

  @Delete('tenants/:tenantId/entitlement-overrides/:featureKey')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse()
  async deleteOverride(
    @Param('tenantId') tenantId: string,
    @Param('featureKey') featureKey: string,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
  ): Promise<void> {
    await this.platform.deleteOverride(tenantId, featureKey, p, meta);
  }

  @Get('git-instances')
  gitInstances() {
    return this.platform.gitInstances();
  }

  @Post('git-instances')
  registerGitInstance(@Body() dto: RegisterGitInstanceDto) {
    return this.platform.registerGitInstance(dto);
  }

  @Put('tenants/:tenantId/git-instance')
  assignGitInstance(
    @Param('tenantId') tenantId: string,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
    @Body() dto: AssignGitInstanceDto,
  ) {
    return this.platform.assignGitInstance(tenantId, dto.instanceName, p, meta);
  }
}
