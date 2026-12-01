import { Global, Module, ServiceUnavailableException } from '@nestjs/common';
import {
  ConverterClient,
  ConverterProtocolError,
  ConverterUnavailableError,
} from '@sep/api-contracts';
import { ErrorCode } from '@sep/shared-types';
import { API_CONFIG, type ApiConfig } from '../../config/api-config';

export const CONVERTER_CLIENT = Symbol('CONVERTER_CLIENT');

/** Signed HTTP client for the internal Query Converter service (ADR-0014). */
@Global()
@Module({
  providers: [
    {
      provide: CONVERTER_CLIENT,
      inject: [API_CONFIG],
      useFactory: (config: ApiConfig) =>
        new ConverterClient({
          url: config.CONVERTER_URL,
          secret: config.CONVERTER_SERVICE_SECRET,
          timeoutMs: config.CONVERTER_TIMEOUT_MS,
        }),
    },
  ],
  exports: [CONVERTER_CLIENT],
})
export class ConverterModule {}

/** Maps converter transport failures to a 503 without leaking details. */
export function converterUnavailable(error: unknown): never {
  if (error instanceof ConverterUnavailableError || error instanceof ConverterProtocolError) {
    throw new ServiceUnavailableException({
      code: ErrorCode.CONVERTER_UNAVAILABLE,
      message: 'The query converter is not available',
    });
  }
  throw error;
}
