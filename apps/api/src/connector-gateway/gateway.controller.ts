import { createReadStream, statSync } from 'node:fs';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
  type PipeTransform,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ZodType } from 'zod';
import {
  CurrentConnector,
  NoClientCertificate,
  type ConnectorPrincipal,
} from './connector-identity.guard';
import { GATEWAY_CONFIG, type GatewayConfig } from './gateway-config';
import { GatewayService } from './gateway.service';
import {
  enrollSchema,
  heartbeatSchema,
  jobResultSchema,
  leaseSchema,
  renewSchema,
} from './schemas';

class Zod<T> implements PipeTransform<unknown, T> {
  constructor(private readonly schema: ZodType<T>) {}
  transform(value: unknown): T {
    const parsed = this.schema.safeParse(value ?? {});
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'VALIDATION_FAILED',
        message: 'Invalid request',
        details: parsed.error.issues
          .slice(0, 10)
          .map((i) => ({ field: i.path.join('.'), message: i.message })),
      });
    }
    return parsed.data;
  }
}

/** Agent-facing API (ADR-0016). Every route except enroll/health requires a client certificate. */
@Controller('connector/v1')
export class GatewayController {
  constructor(
    private readonly gateway: GatewayService,
    @Inject(GATEWAY_CONFIG) private readonly config: GatewayConfig,
  ) {}

  @Get('health')
  @NoClientCertificate()
  health() {
    return { status: 'ok' };
  }

  @Post('enroll')
  @NoClientCertificate()
  @HttpCode(HttpStatus.CREATED)
  enroll(
    @Body(new Zod(enrollSchema)) body: ReturnType<typeof enrollSchema.parse>,
    @Req() req: FastifyRequest,
  ) {
    return this.gateway.enroll(body, req.ip ?? null);
  }

  @Post('renew')
  @HttpCode(HttpStatus.OK)
  renew(
    @CurrentConnector() c: ConnectorPrincipal,
    @Body(new Zod(renewSchema)) body: { csr: string },
  ) {
    return this.gateway.renew(c, body.csr);
  }

  @Post('heartbeat')
  @HttpCode(HttpStatus.OK)
  heartbeat(
    @CurrentConnector() c: ConnectorPrincipal,
    @Body(new Zod(heartbeatSchema)) body: ReturnType<typeof heartbeatSchema.parse>,
  ) {
    return this.gateway.heartbeat(c, body);
  }

  @Get('integrations')
  integrations(@CurrentConnector() c: ConnectorPrincipal) {
    return this.gateway.integrations(c);
  }

  @Post('jobs/lease')
  @HttpCode(HttpStatus.OK)
  lease(
    @CurrentConnector() c: ConnectorPrincipal,
    @Body(new Zod(leaseSchema)) body: { max: number },
  ) {
    return this.gateway.lease(c, body.max);
  }

  @Post('jobs/:jobId/result')
  @HttpCode(HttpStatus.OK)
  result(
    @CurrentConnector() c: ConnectorPrincipal,
    @Param('jobId', new ParseUUIDPipe()) jobId: string,
    @Body(new Zod(jobResultSchema)) body: ReturnType<typeof jobResultSchema.parse>,
  ) {
    return this.gateway.result(c, jobId, body);
  }

  /** Signed update manifest; the agent verifies the Ed25519 signature itself. */
  @Get('update')
  update(@CurrentConnector() _c: ConnectorPrincipal) {
    return this.gateway.updateManifest();
  }

  @Get('update/artifact')
  artifact(@CurrentConnector() _c: ConnectorPrincipal, @Res() reply: FastifyReply) {
    const path = this.config.CONNECTOR_UPDATE_ARTIFACT_PATH;
    if (!path) throw new NotFoundException();
    let size: number;
    try {
      size = statSync(path).size;
    } catch {
      throw new NotFoundException();
    }
    return reply
      .header('content-type', 'application/octet-stream')
      .header('content-length', String(size))
      .send(createReadStream(path));
  }
}
