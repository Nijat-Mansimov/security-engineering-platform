import {
  BadRequestException,
  Body,
  Controller,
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
import { ApiAcceptedResponse, ApiHeader, ApiTags } from '@nestjs/swagger';
import { ErrorCode, Permission } from '@sep/shared-types';
import type { FastifyReply } from 'fastify';
import { RequirePermission, RequireTenantMember } from '../../common/auth/auth.decorators';
import {
  CurrentAuthz,
  CurrentPrincipal,
  CurrentRequestMeta,
  type AuthenticatedPrincipal,
  type AuthorizationContext,
  type RequestMeta,
} from '../../common/auth/principal';
import { PaginationQueryDto } from '../../common/pagination/pagination';
import { IDEMPOTENCY_KEY_PATTERN } from '../conversions/dto/conversions.dto';
import { DeploymentsService } from './deployments.service';
import {
  CreateDeploymentDto,
  DecisionDto,
  DeploymentListQueryDto,
  UpsertDeploymentPolicyDto,
} from './dto';

const ORG = { organization: 'organizationId' } as const;
const ID = new ParseUUIDPipe();

@ApiTags('deployments')
@Controller('tenants/:tenantId/organizations/:organizationId/deployment-policy')
export class DeploymentPolicyController {
  constructor(private readonly deployments: DeploymentsService) {}

  @Get()
  @RequirePermission(Permission.DEPLOYMENT_READ, ORG)
  get(@CurrentAuthz() a: AuthorizationContext, @CurrentPrincipal() p: AuthenticatedPrincipal) {
    return this.deployments.getPolicy(a, p.userId);
  }

  /** Creates or replaces the organization policy. Production always needs ≥ 1 approval and no self-approval. */
  @Put()
  @RequirePermission(Permission.DEPLOYMENT_POLICY_MANAGE, ORG)
  upsert(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
    @Body() dto: UpsertDeploymentPolicyDto,
  ) {
    return this.deployments.upsertPolicy(a, p, dto, meta);
  }
}

@ApiTags('deployments')
@Controller('tenants/:tenantId/organizations/:organizationId/deployments')
export class DeploymentsController {
  constructor(private readonly deployments: DeploymentsService) {}

  /**
   * Requests a deployment of a stored rule to an integration. Requires
   * `rule.deploy` on the rule's repository (checked in the service) and an
   * organization deployment policy.
   */
  @Post()
  @RequireTenantMember(ORG)
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiAcceptedResponse()
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  async create(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
    @Body() dto: CreateDeploymentDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    if (idempotencyKey !== undefined && !IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
      throw new BadRequestException({
        code: ErrorCode.VALIDATION_FAILED,
        message: 'Idempotency-Key must be 1-128 characters of [A-Za-z0-9._:-]',
      });
    }
    const { deployment, replayed } = await this.deployments.create(a, p, dto, idempotencyKey, meta);
    if (replayed) void reply.header('idempotent-replayed', 'true');
    return deployment;
  }

  @Get()
  @RequirePermission(Permission.DEPLOYMENT_READ, ORG)
  list(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Query() q: DeploymentListQueryDto,
  ) {
    return this.deployments.list(a, p.userId, q);
  }

  @Get(':deploymentId')
  @RequirePermission(Permission.DEPLOYMENT_READ, ORG)
  get(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Param('deploymentId', ID) id: string,
  ) {
    return this.deployments.get(a, p.userId, id);
  }

  @Get(':deploymentId/logs')
  @RequirePermission(Permission.DEPLOYMENT_READ, ORG)
  logs(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Param('deploymentId', ID) id: string,
    @Query() q: PaginationQueryDto,
  ) {
    return this.deployments.logs(a, p.userId, id, q);
  }

  @Post(':deploymentId/approve')
  @RequirePermission(Permission.DEPLOYMENT_APPROVE, ORG)
  @HttpCode(HttpStatus.OK)
  approve(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
    @Param('deploymentId', ID) id: string,
    @Body() dto: DecisionDto,
  ) {
    return this.deployments.approve(a, p, id, dto, meta);
  }

  @Post(':deploymentId/reject')
  @RequirePermission(Permission.DEPLOYMENT_APPROVE, ORG)
  @HttpCode(HttpStatus.OK)
  reject(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
    @Param('deploymentId', ID) id: string,
    @Body() dto: DecisionDto,
  ) {
    return this.deployments.reject(a, p, id, dto, meta);
  }

  /** The requester (or an approver) withdraws a deployment that is still awaiting approval. */
  @Post(':deploymentId/cancel')
  @RequirePermission(Permission.DEPLOYMENT_READ, ORG)
  @HttpCode(HttpStatus.OK)
  cancel(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
    @Param('deploymentId', ID) id: string,
  ) {
    return this.deployments.cancel(a, p, id, meta);
  }

  /** Requests a rollback (new deployment through the same policy and approvals). */
  @Post(':deploymentId/rollback')
  @RequirePermission(Permission.DEPLOYMENT_READ, ORG)
  @HttpCode(HttpStatus.ACCEPTED)
  rollback(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
    @Param('deploymentId', ID) id: string,
  ) {
    return this.deployments.rollback(a, p, id, meta);
  }
}
