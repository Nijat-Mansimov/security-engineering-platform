import { z } from 'zod';
import {
  Capability,
  ProviderRegistry,
  type IntegrationAdapter,
  type ProviderDescriptor,
} from './index';

const descriptor = (key: string, capabilities: Capability[]): ProviderDescriptor => ({
  key,
  name: key,
  vendor: 'Test',
  capabilities,
  dialects: ['test:q'],
  credentialKinds: [],
  executionModes: ['DIRECT'],
  configSchema: z.object({}),
  notes: [],
});

const health = async () => ({ healthy: true, errorCode: null, detail: null });

describe('ProviderRegistry', () => {
  it('registers adapters whose methods match their capabilities', () => {
    const adapter: IntegrationAdapter = {
      descriptor: descriptor('ok', [Capability.RULE_DEPLOY, Capability.RULE_CREATE]),
      healthCheck: health,
      deployRule: async () => ({ externalId: 'x', outcome: 'created' }),
    };
    const registry = new ProviderRegistry([adapter]);
    expect(registry.get('ok')).toBe(adapter);
    expect(registry.has('ok', Capability.RULE_DEPLOY)).toBe(true);
    expect(registry.has('ok', Capability.RULE_DELETE)).toBe(false);
    expect(registry.has('missing', Capability.RULE_DEPLOY)).toBe(false);
  });

  it('rejects declared capabilities without implementation', () => {
    expect(
      () =>
        new ProviderRegistry([
          { descriptor: descriptor('bad', [Capability.RULE_DELETE]), healthCheck: health },
        ]),
    ).toThrow(/without implementing/);
  });

  it('rejects undeclared implementations, duplicates and bad keys', () => {
    expect(
      () =>
        new ProviderRegistry([
          {
            descriptor: descriptor('bad', []),
            healthCheck: health,
            deleteRule: async () => ({ deleted: true }),
          },
        ]),
    ).toThrow(/without declaring/);
    const a: IntegrationAdapter = { descriptor: descriptor('dup', []), healthCheck: health };
    expect(() => new ProviderRegistry([a, a])).toThrow(/duplicate/);
    expect(
      () => new ProviderRegistry([{ descriptor: descriptor('Bad Key', []), healthCheck: health }]),
    ).toThrow(/invalid provider key/);
  });
});
