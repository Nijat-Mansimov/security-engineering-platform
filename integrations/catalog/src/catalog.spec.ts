import { createDefaultProviderRegistry, describeProvider } from './index';

describe('default provider registry', () => {
  it('contains Splunk and Cortex XSIAM with JSON-serialisable descriptions', () => {
    const registry = createDefaultProviderRegistry();
    expect(registry.list().map((a) => a.descriptor.key)).toEqual(['splunk', 'cortex-xsiam']);
    for (const adapter of registry.list()) {
      const described = describeProvider(adapter.descriptor);
      expect(JSON.parse(JSON.stringify(described))).toEqual(described);
      expect(described.configSchema).toMatchObject({ type: 'object' });
    }
  });
});
