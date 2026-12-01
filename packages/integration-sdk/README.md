# @sep/integration-sdk

Vendor-neutral integration contract (ADR-0015):

- `Capability` (`rule.read`, `rule.create`, `rule.update`, `rule.validate`,
  `rule.deploy`, `rule.delete`, `rule.status.read`), `IntegrationAdapter`,
  `ProviderDescriptor`, `RuleSnapshot`;
- `ProviderRegistry` — refuses adapters whose implemented methods and declared
  capabilities disagree;
- `AdapterError` with stable codes (`integration.auth_failed`, …,
  retryable flag);
- `SafeHttpClient` — SSRF-safe outbound HTTP (scheme allow-list, DNS
  resolution with blocked ranges, connection pinned to the checked address,
  no redirects, timeouts, response cap). Adapters receive it as
  `HttpTransport`, so tests substitute a fake.
