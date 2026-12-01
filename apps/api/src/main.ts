import './telemetry';
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { ConfigValidationError, parseEnv } from '@sep/configuration';
import { AppModule } from './app.module';
import { configureApp, createFastifyAdapter } from './bootstrap';
import { apiConfigSchema } from './config/api-config';

async function bootstrap(): Promise<void> {
  const config = parseEnv(apiConfigSchema);
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule.register(config),
    createFastifyAdapter(config),
    // rawBody: webhook signatures are verified over the exact received bytes.
    { bufferLogs: true, rawBody: true },
  );
  await configureApp(app, config);
  app.enableShutdownHooks();
  await app.listen({ port: config.PORT, host: config.HOST });
}

bootstrap().catch((error: unknown) => {
  const message =
    error instanceof ConfigValidationError
      ? error.message
      : `API failed to start: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`;
  process.stderr.write(`${message}\n`);
  process.exit(1);
});
