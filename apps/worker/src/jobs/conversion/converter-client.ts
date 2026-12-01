import type { Provider } from '@nestjs/common';
import { ConverterClient } from '@sep/api-contracts';
import { WORKER_CONFIG, type WorkerConfig } from '../../config/worker-config';

export const CONVERTER_CLIENT = Symbol('CONVERTER_CLIENT');

export const converterClientProvider: Provider = {
  provide: CONVERTER_CLIENT,
  inject: [WORKER_CONFIG],
  useFactory: (config: WorkerConfig) =>
    new ConverterClient({
      url: config.CONVERTER_URL,
      secret: config.CONVERTER_SERVICE_SECRET,
      timeoutMs: config.CONVERTER_TIMEOUT_MS,
    }),
};
