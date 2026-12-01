import { DynamicModule, Global, Module } from '@nestjs/common';
import { API_CONFIG, ApiConfig } from './api-config';

/**
 * Provides the already-validated, frozen configuration object. Parsing happens
 * once in main.ts (fail fast, before Nest starts) so tests can inject their own.
 */
@Global()
@Module({})
export class ConfigModule {
  static forRoot(config: ApiConfig): DynamicModule {
    return {
      module: ConfigModule,
      providers: [{ provide: API_CONFIG, useValue: config }],
      exports: [API_CONFIG],
    };
  }
}
