import { ALL_CAPABILITIES, Capability, type IntegrationAdapter } from './adapter';

const METHOD_FOR: Partial<Record<Capability, keyof IntegrationAdapter>> = {
  [Capability.RULE_READ]: 'listRules',
  [Capability.RULE_CREATE]: 'deployRule',
  [Capability.RULE_UPDATE]: 'deployRule',
  [Capability.RULE_DEPLOY]: 'deployRule',
  [Capability.RULE_VALIDATE]: 'validateRule',
  [Capability.RULE_DELETE]: 'deleteRule',
  [Capability.RULE_STATUS_READ]: 'getRuleStatus',
};

export class ProviderRegistry {
  private readonly adapters = new Map<string, IntegrationAdapter>();

  constructor(adapters: readonly IntegrationAdapter[]) {
    for (const adapter of adapters) this.register(adapter);
  }

  private register(adapter: IntegrationAdapter): void {
    const { key, capabilities } = adapter.descriptor;
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(key)) throw new Error(`invalid provider key ${key}`);
    if (this.adapters.has(key)) throw new Error(`duplicate provider ${key}`);
    for (const capability of capabilities) {
      if (!ALL_CAPABILITIES.includes(capability)) {
        throw new Error(`provider ${key} declares unknown capability ${capability}`);
      }
      const method = METHOD_FOR[capability];
      if (method && typeof adapter[method] !== 'function') {
        throw new Error(`provider ${key} declares ${capability} without implementing ${method}`);
      }
    }
    for (const [capability, method] of Object.entries(METHOD_FOR)) {
      if (
        typeof adapter[method] === 'function' &&
        !capabilities.includes(capability as Capability)
      ) {
        // An implemented method without a declared capability is allowed only
        // when another declared capability uses the same method.
        const shared = Object.entries(METHOD_FOR).some(
          ([other, m]) => m === method && capabilities.includes(other as Capability),
        );
        if (!shared) throw new Error(`provider ${key} implements ${method} without declaring it`);
      }
    }
    this.adapters.set(key, adapter);
  }

  get(key: string): IntegrationAdapter | undefined {
    return this.adapters.get(key);
  }

  list(): IntegrationAdapter[] {
    return [...this.adapters.values()];
  }

  has(key: string, capability: Capability): boolean {
    return this.adapters.get(key)?.descriptor.capabilities.includes(capability) ?? false;
  }
}
