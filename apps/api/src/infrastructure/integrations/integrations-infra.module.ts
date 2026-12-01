import { Global, Module, UnprocessableEntityException } from '@nestjs/common';
import { EnvelopeCipher, createKeyEncryptionKeyProvider } from '@sep/crypto';
import { createDefaultProviderRegistry } from '@sep/integrations';
import {
  OutboundBlockedError,
  SafeHttpClient,
  parseHostList,
  type ProviderRegistry,
} from '@sep/integration-sdk';
import { ErrorCode } from '@sep/shared-types';
import { API_CONFIG, type ApiConfig } from '../../config/api-config';

export const PROVIDER_REGISTRY = Symbol('PROVIDER_REGISTRY');
export const CREDENTIAL_CIPHER = Symbol('CREDENTIAL_CIPHER');
export const OUTBOUND_HTTP = Symbol('OUTBOUND_HTTP');

/** Shared building blocks for integrations, connectors and webhooks (ADR-0015). */
@Global()
@Module({
  providers: [
    {
      provide: PROVIDER_REGISTRY,
      useFactory: (): ProviderRegistry => createDefaultProviderRegistry(),
    },
    {
      provide: CREDENTIAL_CIPHER,
      inject: [API_CONFIG],
      useFactory: async (config: ApiConfig) =>
        new EnvelopeCipher(await createKeyEncryptionKeyProvider(config)),
    },
    {
      provide: OUTBOUND_HTTP,
      inject: [API_CONFIG],
      useFactory: (config: ApiConfig) =>
        new SafeHttpClient({
          allowHttp: config.OUTBOUND_ALLOW_HTTP,
          allowedPrivateHosts: parseHostList(config.OUTBOUND_ALLOWED_PRIVATE_HOSTS),
        }),
    },
  ],
  exports: [PROVIDER_REGISTRY, CREDENTIAL_CIPHER, OUTBOUND_HTTP],
})
export class IntegrationsInfraModule {}

/** Validates a customer-supplied URL against the SSRF policy (configuration time). */
export async function assertDestinationAllowed(
  http: SafeHttpClient,
  url: string,
  field: string,
): Promise<void> {
  try {
    await http.resolve(url);
  } catch (error) {
    if (error instanceof OutboundBlockedError) {
      throw new UnprocessableEntityException({
        code: ErrorCode.DESTINATION_NOT_ALLOWED,
        message: `${field}: ${error.message}`,
        details: [{ field, message: error.code }],
      });
    }
    throw error;
  }
}

/** Associated data binding a credential envelope to its row. */
export function credentialAad(tenantId: string, integrationId: string, kind: string): string {
  return `integration_credentials:${tenantId}:${integrationId}:${kind}`;
}

export function webhookSecretAad(tenantId: string, subscriptionId: string): string {
  return `webhook_subscriptions:${tenantId}:${subscriptionId}`;
}
