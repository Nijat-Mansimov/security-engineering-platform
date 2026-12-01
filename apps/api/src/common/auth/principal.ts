import {
  createParamDecorator,
  ExecutionContext,
  InternalServerErrorException,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';

export interface AuthenticatedPrincipal {
  userId: string;
  username: string;
  /** 'user' = human signed in through the IdP; 'service_account' = API key (ADR-0018). */
  kind?: 'user' | 'service_account';
  /** Service accounts: the only tenant they may act in. */
  serviceAccountTenantId?: string;
  /** Token session facts (humans only) for SSO/MFA tenant policies. */
  session?: {
    issuedAt: number;
    identityProvider: string | null;
    amr: string[];
    acr: string | null;
  };
}

export interface ResolvedResource {
  tenantId: string;
  organizationId: string | null;
  teamId: string | null;
  repositoryId: string | null;
}

export interface AuthorizationContext extends ResolvedResource {
  permissions: ReadonlySet<string>;
}

export interface RequestMeta {
  requestId: string;
  ipAddress: string | null;
}

declare module 'fastify' {
  interface FastifyRequest {
    principal?: AuthenticatedPrincipal;
    authz?: AuthorizationContext;
  }
}

/** The authenticated principal. Throws if used on a route without authentication. */
export const CurrentPrincipal = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): AuthenticatedPrincipal => {
    const principal = ctx.switchToHttp().getRequest<FastifyRequest>().principal;
    if (!principal) throw new InternalServerErrorException('principal missing');
    return principal;
  },
);

/** Authorization context resolved by the AuthorizationGuard for tenant routes. */
export const CurrentAuthz = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): AuthorizationContext => {
    const authz = ctx.switchToHttp().getRequest<FastifyRequest>().authz;
    if (!authz) throw new InternalServerErrorException('authorization context missing');
    return authz;
  },
);

export const CurrentRequestMeta = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): RequestMeta => {
    const request = ctx.switchToHttp().getRequest<FastifyRequest>();
    return { requestId: request.id, ipAddress: request.ip ?? null };
  },
);
