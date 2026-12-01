import './telemetry';
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { ConfigValidationError, parseEnv } from '@sep/configuration';
import { Logger } from 'nestjs-pino';
import { ServiceMetrics, startMetricsServer } from '@sep/observability';
import { registerMetricsHook } from '../bootstrap';
import { genReqId, registerRequestIdHook } from '../common/http/request-id';
import { ConnectorCa } from './ca.service';
import { gatewayConfigSchema } from './gateway-config';
import { GatewayModule } from './gateway.module';

/**
 * Connector gateway entry point (ADR-0016): HTTPS with client-certificate
 * verification against the connector CA. TLS must terminate here, never in a
 * proxy in front of it.
 */
async function bootstrap(): Promise<void> {
  const config = parseEnv(gatewayConfigSchema);
  const ca = await ConnectorCa.load(config.CONNECTOR_CA_CERT, config.CONNECTOR_CA_KEY);
  const server = await ca.issueServerCertificate(config.CONNECTOR_GATEWAY_HOSTNAMES);
  const adapter = new FastifyAdapter({
    genReqId,
    bodyLimit: config.BODY_LIMIT_BYTES,
    https: {
      key: server.keyPem,
      cert: server.certPem,
      ca: ca.caPem,
      // Enrollment is the only route without a client certificate; the guard
      // rejects unauthenticated requests everywhere else.
      requestCert: true,
      rejectUnauthorized: false,
      minVersion: 'TLSv1.2',
    },
  });
  const app = await NestFactory.create<NestFastifyApplication>(
    GatewayModule.register(config, ca),
    adapter,
    {
      bufferLogs: true,
    },
  );
  app.useLogger(app.get(Logger));
  registerRequestIdHook(app.getHttpAdapter().getInstance());
  const metrics = new ServiceMetrics('sep-connector-gateway');
  registerMetricsHook(app.getHttpAdapter().getInstance(), metrics);
  if (config.METRICS_PORT > 0) startMetricsServer(metrics, config.METRICS_PORT);
  app.enableShutdownHooks();
  await app.listen({ port: config.CONNECTOR_GATEWAY_LISTEN_PORT, host: config.HOST });
}

bootstrap().catch((error: unknown) => {
  const message =
    error instanceof ConfigValidationError
      ? error.message
      : `Connector gateway failed to start: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`;
  process.stderr.write(`${message}\n`);
  process.exit(1);
});
