# @sep/integration-splunk

Splunk Enterprise / Splunk Cloud adapter for the integration framework
([ADR-0015](../../docs/adr/0015-integration-framework-and-deployment-workflow.md)).
Declares all seven capabilities. Rules are stored as scheduled saved searches
`SEP-<rule id>`; validation uses `/services/search/parser` (parse only).
Authentication: Splunk authentication token (`Authorization: Bearer`).

Configuration (`splunkConfigSchema`, strict): `baseUrl` (management port),
`app` (default `search`), `owner` (default `nobody`), `cronSchedule`,
`earliestTime`, `latestTime`, optional `caCertificate` (PEM).

Verified against the contract stub in `tests/fixtures/fake-siem` only, not a
live Splunk instance (gap register G-INT-1). The Go agent has an equivalent
implementation in `apps/connector-agent/internal/adapters/splunk`.
