import type { TLSSocket } from 'node:tls';
import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
  UnauthorizedException,
  createParamDecorator,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  ConnectorInstanceStatus,
  ConnectorStatus,
  TenantStatus,
  setConnectorLookup,
  setDbContext,
} from '@sep/database';
import type { FastifyRequest } from 'fastify';
import { DatabaseService } from '../infrastructure/database/database.service';
import { sha256Hex } from './ca.service';

export interface ConnectorPrincipal {
  tenantId: string;
  organizationId: string;
  connectorId: string;
  instanceId: string;
  certNotAfter: Date;
}

declare module 'fastify' {
  interface FastifyRequest {
    connector?: ConnectorPrincipal;
  }
}

const ENROLLMENT_ROUTE = 'sep:connector-enrollment';
/** The only gateway routes reachable without a client certificate. */
export const NoClientCertificate = () => SetMetadata(ENROLLMENT_ROUTE, true);

export const CurrentConnector = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): ConnectorPrincipal => {
    const connector = ctx.switchToHttp().getRequest<FastifyRequest>().connector;
    if (!connector) throw new UnauthorizedException();
    return connector;
  },
);

/**
 * mTLS authentication (ADR-0016): the TLS layer verified the chain to the
 * connector CA; this guard additionally requires the certificate to belong to
 * an ACTIVE instance of an ACTIVE connector in an ACTIVE tenant, so revocation
 * takes effect on the next request.
 */
@Injectable()
export class ConnectorIdentityGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly db: DatabaseService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (
      this.reflector.getAllAndOverride<boolean>(ENROLLMENT_ROUTE, [
        context.getHandler(),
        context.getClass(),
      ])
    ) {
      return true;
    }
    const request = context.switchToHttp().getRequest<FastifyRequest>();
    const socket = request.raw.socket as TLSSocket;
    if (typeof socket.getPeerCertificate !== 'function' || !socket.authorized) {
      throw new UnauthorizedException('Client certificate required');
    }
    const peer = socket.getPeerCertificate(false);
    if (!peer?.raw) throw new UnauthorizedException('Client certificate required');
    const fingerprint = sha256Hex(peer.raw);

    const principal = await this.db.context({ tenantId: null, userId: null }, async (tx) => {
      await setConnectorLookup(tx, { certFingerprint: fingerprint });
      const instance = await tx.connectorInstance.findUnique({
        where: { certFingerprint: fingerprint },
        select: { id: true, tenantId: true, connectorId: true, status: true, certNotAfter: true },
      });
      if (!instance) return null;
      await setDbContext(tx, { tenantId: instance.tenantId, userId: null });
      const connector = await tx.connector.findUnique({
        where: { tenantId_id: { tenantId: instance.tenantId, id: instance.connectorId } },
        select: {
          status: true,
          organizationId: true,
          organization: { select: { tenant: { select: { status: true } } } },
        },
      });
      return { instance, connector };
    });
    if (!principal?.connector) throw new UnauthorizedException('Unknown client certificate');
    const { instance, connector } = principal;
    if (
      instance.status !== ConnectorInstanceStatus.ACTIVE ||
      connector.status !== ConnectorStatus.ACTIVE ||
      connector.organization.tenant.status !== TenantStatus.ACTIVE
    ) {
      throw new ForbiddenException('Connector instance is not active');
    }
    if (instance.certNotAfter.getTime() <= Date.now())
      throw new UnauthorizedException('Certificate expired');
    request.connector = {
      tenantId: instance.tenantId,
      organizationId: connector.organizationId,
      connectorId: instance.connectorId,
      instanceId: instance.id,
      certNotAfter: instance.certNotAfter,
    };
    return true;
  }
}
