import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ErrorCode } from '@sep/shared-types';
import type { FastifyRequest } from 'fastify';
import {
  IDENTITY_PROVIDER_ADAPTER,
  InvalidTokenError,
  type IdentityProviderAdapter,
} from '../../modules/identity/identity-provider.adapter';
import {
  IdentityService,
  SessionRevokedError,
  UserDeactivatedError,
} from '../../modules/identity/identity.service';
import {
  ApiKeyAuthenticator,
  InvalidApiKeyError,
  looksLikeApiKey,
} from '../../modules/service-accounts/api-keys.service';
import { ACCESS_METADATA, type AccessRule } from './auth.decorators';

const BEARER_PATTERN = /^Bearer ([A-Za-z0-9\-._~+/]+=*)$/;

/** Authenticates every non-public route with an OIDC bearer access token. */
@Injectable()
export class AuthenticationGuard implements CanActivate {
  private readonly logger = new Logger(AuthenticationGuard.name);

  constructor(
    private readonly reflector: Reflector,
    @Inject(IDENTITY_PROVIDER_ADAPTER) private readonly idp: IdentityProviderAdapter,
    private readonly identity: IdentityService,
    private readonly apiKeys: ApiKeyAuthenticator,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const rule = this.reflector.getAllAndOverride<AccessRule | undefined>(ACCESS_METADATA, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (rule?.kind === 'public') return true;

    const request = context.switchToHttp().getRequest<FastifyRequest>();
    const match = BEARER_PATTERN.exec(request.headers.authorization ?? '');
    if (!match?.[1]) throw new UnauthorizedException('Authentication required');

    // Service-account API keys (ADR-0018).
    if (looksLikeApiKey(match[1])) {
      try {
        request.principal = await this.apiKeys.authenticate(match[1]);
        return true;
      } catch (error) {
        if (error instanceof InvalidApiKeyError) {
          this.logger.debug({ reason: error.reason, requestId: request.id }, 'Rejected API key');
          throw new UnauthorizedException('Invalid or expired API key');
        }
        throw error;
      }
    }

    let identity;
    try {
      identity = await this.idp.verifyAccessToken(match[1]);
    } catch (error) {
      if (error instanceof InvalidTokenError) {
        this.logger.debug({ reason: error.reason, requestId: request.id }, 'Rejected access token');
        throw new UnauthorizedException('Invalid or expired access token');
      }
      this.logger.error(
        { reason: error instanceof Error ? error.message : 'unknown', requestId: request.id },
        'Identity provider unavailable',
      );
      throw new HttpException(
        {
          code: ErrorCode.IDENTITY_PROVIDER_UNAVAILABLE,
          message: 'Identity provider unavailable',
        },
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }

    try {
      request.principal = await this.identity.resolvePrincipal(identity, {
        requestId: request.id,
        ipAddress: request.ip ?? null,
      });
    } catch (error) {
      if (error instanceof SessionRevokedError) {
        throw new UnauthorizedException('Session revoked; sign in again');
      }
      if (error instanceof UserDeactivatedError) {
        throw new ForbiddenException({
          code: ErrorCode.USER_DEACTIVATED,
          message: 'User account is deactivated',
        });
      }
      throw error;
    }
    return true;
  }
}
