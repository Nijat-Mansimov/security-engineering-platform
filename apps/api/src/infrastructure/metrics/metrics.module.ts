import { Global, Inject, Module, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { ServiceMetrics, startMetricsServer } from '@sep/observability';
import type { Server } from 'node:http';
import { API_CONFIG, type ApiConfig } from '../../config/api-config';

export const SERVICE_METRICS = Symbol('SERVICE_METRICS');

/** Prometheus metrics on an internal port (ADR-0020). */
@Global()
@Module({
  providers: [
    {
      provide: SERVICE_METRICS,
      inject: [API_CONFIG],
      useFactory: (config: ApiConfig) =>
        new ServiceMetrics(process.env.OTEL_SERVICE_NAME ?? config.METRICS_SERVICE_NAME),
    },
  ],
  exports: [SERVICE_METRICS],
})
export class MetricsModule implements OnModuleInit, OnModuleDestroy {
  private server: Server | null = null;

  constructor(
    @Inject(SERVICE_METRICS) private readonly metrics: ServiceMetrics,
    @Inject(API_CONFIG) private readonly config: ApiConfig,
  ) {}

  onModuleInit(): void {
    if (this.config.METRICS_PORT > 0)
      this.server = startMetricsServer(this.metrics, this.config.METRICS_PORT);
  }

  onModuleDestroy(): void {
    this.server?.close();
  }
}
