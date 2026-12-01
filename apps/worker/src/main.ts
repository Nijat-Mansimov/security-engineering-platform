import './telemetry';
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { ConfigValidationError, parseEnv } from '@sep/configuration';
import { Logger } from 'nestjs-pino';
import { workerConfigSchema } from './config/worker-config';
import { WorkerModule } from './worker.module';

async function bootstrap(): Promise<void> {
  const config = parseEnv(workerConfigSchema);
  const app = await NestFactory.create<NestFastifyApplication>(
    WorkerModule.register(config),
    new FastifyAdapter(),
    { bufferLogs: true },
  );
  app.useLogger(app.get(Logger));
  // SIGTERM -> close BullMQ workers gracefully (in-flight jobs finish first).
  app.enableShutdownHooks();
  await app.listen({ port: config.HEALTH_PORT, host: config.HEALTH_HOST });
}

bootstrap().catch((error: unknown) => {
  const message =
    error instanceof ConfigValidationError
      ? error.message
      : `Worker failed to start: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`;
  process.stderr.write(`${message}\n`);
  process.exit(1);
});
