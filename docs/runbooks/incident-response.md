# Incident response

For operational incidents (outage, degradation) start from the alert's section
in [operations](operations.md). This page covers security incidents and the
general flow.

## Severity

| Sev | Examples                                                                                                            | Response                                                 |
| --- | ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| 1   | Cross-tenant data exposure, leaked master secret/KEK/CA key, unapproved production deployment, platform-wide outage | immediately, all hands, customer notice per contract/law |
| 2   | One tenant affected, compromised customer credential or API key, degraded SLO                                       | within 1 h                                               |
| 3   | Single-user issue, failed job class with workaround                                                                 | next business day                                        |

## Flow

1. **Declare** — open an incident record (time, reporter, severity, owner).
2. **Contain** — stop the damage (below), preserve evidence before deleting anything.
3. **Investigate** — `audit_logs` (who did what, per tenant), request ids in
   logs, traces, CloudTrail (KMS decrypts, Secrets Manager reads), VPC flow
   logs (rejected traffic), Forgejo logs.
4. **Recover** — rotate secrets ([secret rotation](secret-rotation.md)),
   restore data if needed ([disaster recovery](disaster-recovery.md)).
5. **Communicate** — affected tenants; regulators where required.
6. **Review** — blameless post-incident review within 5 business days; add
   regression tests and update the gap register / runbooks.

## Containment playbooks

| Situation                                                       | Action                                                                                                                                                                                                    |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Customer API key or Git token leaked                            | Workspace admin revokes it (API); revocation is immediate. Check `last_used_at` and audit entries for misuse.                                                                                             |
| User account compromised                                        | Disable the user in the IdP and revoke its sessions (`/sessions` endpoints, IdP); SCIM deprovisioning removes access.                                                                                     |
| Integration (SIEM) credential leaked                            | Replace the credential in the integration (write-only API), then revoke it at the vendor.                                                                                                                 |
| Connector agent host compromised                                | Revoke the agent (certificate revoked at the gateway on the next request); re-enrol a new agent.                                                                                                          |
| Suspected unapproved deployment                                 | Check `deployments` + approval rows and audit; deployments require approval by policy (DB triggers enforce state transitions). Disable the integration to stop further executions.                        |
| Master secret / KEK / CA key leaked                             | Sev 1: rotate per [secret rotation](secret-rotation.md); for KEKs re-wrap immediately; for the CA re-enrol agents.                                                                                        |
| Suspected cross-tenant access                                   | Sev 1: preserve logs, identify the route; RLS denies cross-tenant reads at the database even if a check is missing — verify with `tests/isolation` and the security sweep (`node --test tests/security`). |
| Malicious detection content / prompt injection via repositories | Content is untrusted input; AI-generated queries are never executed automatically. Remove the content, review conversions created from it.                                                                |

## Evidence

- Export relevant `audit_logs` rows (per tenant) and log streams before
  retention expires; keep them read-only.
- Do not restart compromised hosts before memory/disk evidence is captured
  if forensic analysis is required.
