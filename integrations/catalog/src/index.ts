import { XsiamAdapter } from '@sep/integration-cortex-xsiam';
import { ProviderRegistry, type ProviderDescriptor } from '@sep/integration-sdk';
import { SplunkAdapter } from '@sep/integration-splunk';
import { z } from 'zod';

export function createDefaultProviderRegistry(): ProviderRegistry {
  return new ProviderRegistry([new SplunkAdapter(), new XsiamAdapter()]);
}

/** JSON-safe provider description for the API catalogue. */
export function describeProvider(descriptor: ProviderDescriptor) {
  return {
    key: descriptor.key,
    name: descriptor.name,
    vendor: descriptor.vendor,
    capabilities: [...descriptor.capabilities],
    dialects: [...descriptor.dialects],
    credentialKinds: descriptor.credentialKinds.map((c) => ({ ...c })),
    executionModes: [...descriptor.executionModes],
    configSchema: z.toJSONSchema(descriptor.configSchema, { io: 'input' }),
    notes: [...descriptor.notes],
  };
}
