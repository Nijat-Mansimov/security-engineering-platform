import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyRequest } from 'fastify';
import { AuthorizationService } from '../../modules/authorization/authorization.service';
import { DatabaseService } from '../../infrastructure/database/database.service';
import { ACCESS_METADATA, type AccessRule, type ResourceParams } from './auth.decorators';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Deny-by-default authorization. Runs after AuthenticationGuard.
 *  - routes without an access rule are rejected (fail closed)
 *  - non-members / foreign resources -> 404, missing permission -> 403
 */
@Injectable()
export class AuthorizationGuard implements CanActivate {
  private readonly logger = new Logger(AuthorizationGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly authorization: AuthorizationService,
    private readonly db: DatabaseService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const rule = this.reflector.getAllAndOverride<AccessRule | undefined>(ACCESS_METADATA, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!rule) {
      this.logger.error(
        { handler: `${context.getClass().name}.${context.getHandler().name}` },
        'Route has no access rule — denied',
      );
      throw new ForbiddenException();
    }
    if (rule.kind === 'public') return true;

    const request = context.switchToHttp().getRequest<FastifyRequest>();
    const principal = request.principal;
    if (!principal) throw new InternalServerErrorException('principal missing');
    const serviceAccount = principal.kind === 'service_account';
    if (rule.kind === 'platform-operator') {
      if (serviceAccount) throw new ForbiddenException();
      const operator = await this.db.global.platformOperator.findUnique({
        where: { userId: principal.userId },
        select: { userId: true },
      });
      if (!operator) throw new ForbiddenException();
      return true;
    }
    if (rule.kind === 'authenticated') {
      // Service accounts act only inside their own workspace (ADR-0018).
      if (serviceAccount) {
        throw new ForbiddenException({
          code: 'FORBIDDEN',
          message: 'Not available to service accounts',
        });
      }
      return true;
    }

    const resource = this.resourceFromParams(request, rule.params);
    if (serviceAccount && resource.tenantId !== principal.serviceAccountTenantId) {
      throw new NotFoundException();
    }
    const decision = await this.authorization.resolve(principal.userId, resource);
    if (decision.outcome === 'not_found') throw new NotFoundException();
    if (rule.kind === 'permission' && !decision.context.permissions.has(rule.permission)) {
      throw new ForbiddenException();
    }
    request.authz = decision.context;
    return true;
  }

  private resourceFromParams(request: FastifyRequest, params: ResourceParams) {
    const values = (request.params ?? {}) as Record<string, string | undefined>;
    const read = (name: string | undefined): string | null => {
      if (!name) return null;
      const value = values[name];
      if (value === undefined) {
        throw new InternalServerErrorException(`route param ${name} missing`);
      }
      if (!UUID_RE.test(value)) throw new NotFoundException();
      return value.toLowerCase();
    };
    const tenantId = read(params.tenant);
    if (!tenantId) throw new InternalServerErrorException('tenant param missing');
    return {
      tenantId,
      organizationId: read(params.organization),
      teamId: read(params.team),
      repositoryId: read(params.repository),
    };
  }
}
