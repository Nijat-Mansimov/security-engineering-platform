import type { IncomingMessage } from 'node:http';
import { Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { API_CONFIG, ApiConfig } from '../../config/api-config';
import { resolveRequestId } from '../http/request-id';

/** Header and body paths that must never reach log storage. */
export const REDACTED_LOG_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-api-key"]',
  'req.headers["x-diagnostics-token"]',
  'req.headers["x-sep-billing-signature"]',
  'req.headers["x-gitea-signature"]',
  'req.headers["x-forgejo-signature"]',
  'res.headers["set-cookie"]',
  '*.password',
  '*.token',
  '*.secret',
];

@Module({
  imports: [
    LoggerModule.forRootAsync({
      inject: [API_CONFIG],
      useFactory: (config: ApiConfig) => ({
        pinoHttp: {
          level: config.LOG_LEVEL,
          base: { service: 'sep-api' },
          customAttributeKeys: { reqId: 'requestId' },
          genReqId: (req: IncomingMessage) =>
            (req as IncomingMessage & { id?: string }).id ?? resolveRequestId(undefined),
          redact: { paths: REDACTED_LOG_PATHS, censor: '[REDACTED]' },
          autoLogging: {
            ignore: (req: IncomingMessage) => req.url?.startsWith('/api/v1/health/') ?? false,
          },
        },
      }),
    }),
  ],
})
export class LoggingModule {}
