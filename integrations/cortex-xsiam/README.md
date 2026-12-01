# @sep/integration-cortex-xsiam

Cortex XSIAM adapter for the integration framework
([ADR-0015](../../docs/adr/0015-integration-framework-and-deployment-workflow.md)).
Rules are stored as correlation rules `SEP-<rule id>` through
`/public_api/v1/correlations/{get,insert,delete}`. Standard and advanced API
keys are supported (`x-xdr-auth-id`; advanced: nonce + millisecond timestamp +
`sha256(key + nonce + timestamp)`).

`rule.validate` is **not** declared: XSIAM has no parse-only endpoint and
running a query is not validation; XQL syntax is checked by the platform's
converter before a rule can be deployed.

Configuration (`xsiamConfigSchema`, strict): `baseUrl`, `apiKeyId`, `keyType`
(`advanced` default), `schedule`, `searchWindow`, `timezone`, `alertCategory`,
optional `caCertificate`.

The correlation-rule field set (`execution_mode`, `search_window`,
`simple_schedule`, `dataset`, `action`, `mapping_strategy`, severity enums) is
based on the public API documentation and verified against the contract stub
only, not a live tenant (gap register G-INT-1).
