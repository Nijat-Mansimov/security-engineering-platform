import { readFileSync } from 'node:fs';
import helmet from '@fastify/helmet';
import { VersioningType } from '@nestjs/common';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Logger } from 'nestjs-pino';
import { genReqId, registerRequestIdHook } from './common/http/request-id';
import type { ApiConfig } from './config/api-config';
import { ServiceMetrics } from '@sep/observability';
import type { FastifyInstance } from 'fastify';
import { SERVICE_METRICS } from './infrastructure/metrics/metrics.module';
import { DIAGNOSTICS_TOKEN_HEADER } from './modules/system-diagnostics/diagnostics-token.guard';
import { GitGatewayService } from './modules/git/git-gateway.service';

const GIT_CONTENT_TYPES = [
  'application/x-git-upload-pack-request',
  'application/x-git-receive-pack-request',
];

export const API_GLOBAL_PREFIX = 'api';
/** 10 MiB of files as base64 plus JSON overhead. */
export const FILE_COMMIT_BODY_LIMIT = 15 * 1024 * 1024;
export const API_DOCS_PATH = 'api/docs';

export function createFastifyAdapter(config: ApiConfig): FastifyAdapter {
  return new FastifyAdapter({
    genReqId,
    trustProxy: config.TRUST_PROXY,
    bodyLimit: config.BODY_LIMIT_BYTES,
    ...(config.TLS_CERT_FILE && config.TLS_KEY_FILE
      ? {
          https: {
            cert: readFileSync(config.TLS_CERT_FILE),
            key: readFileSync(config.TLS_KEY_FILE),
            minVersion: 'TLSv1.2' as const,
          },
        }
      : {}),
  });
}

/**
 * Cross-cutting HTTP configuration shared by main.ts and the HTTP tests so the
 * tested application is configured exactly like the deployed one.
 */
export async function configureApp(app: NestFastifyApplication, config: ApiConfig): Promise<void> {
  app.useLogger(app.get(Logger));
  app.setGlobalPrefix(API_GLOBAL_PREFIX);
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });

  await app.register(helmet, {
    // Swagger UI needs inline styles/scripts; it is disabled outside development.
    contentSecurityPolicy: config.SWAGGER_ENABLED
      ? {
          directives: {
            defaultSrc: ["'self'"],
            styleSrc: ["'self'", "'unsafe-inline'"],
            scriptSrc: ["'self'", "'unsafe-inline'"],
            imgSrc: ["'self'", 'data:'],
          },
        }
      : undefined,
  });
  const fastify = app.getHttpAdapter().getInstance();
  // Web commits ("Upload files") carry base64 content: larger limit on that route only.
  fastify.addHook('onRoute', (route) => {
    if (route.method === 'POST' && route.url.endsWith('/repositories/:repositoryId/contents')) {
      route.bodyLimit = FILE_COMMIT_BODY_LIMIT;
    }
  });
  registerRequestIdHook(fastify);
  registerMetricsHook(fastify, app.get<ServiceMetrics>(SERVICE_METRICS));
  // SCIM clients send application/scim+json (RFC 7644).
  fastify.addContentTypeParser(
    'application/scim+json',
    { parseAs: 'string' },
    (_request, body, done) => {
      try {
        done(null, body ? JSON.parse(body as string) : {});
      } catch {
        const error = Object.assign(new Error('Invalid JSON'), { statusCode: 400 });
        done(error, undefined);
      }
    },
  );

  // Git smart-HTTP gateway: raw Fastify route outside /api so pack data is
  // streamed (never buffered or parsed) and not subject to the JSON body limit.
  fastify.addContentTypeParser(GIT_CONTENT_TYPES, (_request, payload, done) => done(null, payload));
  const gitGateway = app.get(GitGatewayService);
  fastify.route({
    method: ['GET', 'POST'],
    url: '/git/*',
    handler: (request, reply) => gitGateway.handle(request, reply),
  });

  if (config.SWAGGER_ENABLED) {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder()
        .setTitle('Security Engineering Platform API')
        .setDescription('Core REST API. All endpoints are served under /api/v1.')
        .setVersion('v1')
        .addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT' })
        .addApiKey({ type: 'apiKey', in: 'header', name: DIAGNOSTICS_TOKEN_HEADER }, 'diagnostics')
        .build(),
    );
    SwaggerModule.setup(API_DOCS_PATH, app, document, {
      jsonDocumentUrl: `${API_DOCS_PATH}/openapi.json`,
    });
  }
}

/** Request duration by route template (never raw URLs: no ids, no query strings). */
export function registerMetricsHook(fastify: FastifyInstance, metrics: ServiceMetrics): void {
  fastify.addHook('onResponse', (request, reply, done) => {
    const route = request.routeOptions?.url ?? 'unmatched';
    if (!route.includes('/health/') && !route.endsWith('/health')) {
      metrics.httpDuration.observe(
        {
          method: request.method,
          route: route.startsWith('/git/') ? '/git/*' : route,
          status_class: ServiceMetrics.statusClass(reply.statusCode),
        },
        reply.elapsedTime / 1000,
      );
    }
    done();
  });
}
