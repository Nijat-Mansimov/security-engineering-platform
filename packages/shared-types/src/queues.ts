/**
 * Queue and job names are part of the contract between producers (API) and
 * consumers (worker). Never rename a value in place: add a new one and migrate.
 */
export const QueueName = {
  SYSTEM: 'system',
  GIT: 'git',
  DETECTION: 'detection',
  CONVERSION: 'conversion',
  DEPLOYMENT: 'deployment',
  WEBHOOK: 'webhook',
  CONNECTOR: 'connector',
  COMMERCIAL: 'commercial',
} as const;
export type QueueName = (typeof QueueName)[keyof typeof QueueName];

export const SystemJobName = {
  /** Diagnostic round-trip: API -> Redis -> worker -> PostgreSQL. */
  PING: 'system.ping',
} as const;
export type SystemJobName = (typeof SystemJobName)[keyof typeof SystemJobName];

/** Redis key prefix for every BullMQ queue owned by the platform. */
export const QUEUE_PREFIX = 'sep';

export const GitJobName = {
  /** Reconcile Forgejo collaborators with platform RBAC (one repository or a whole tenant). */
  SYNC_ACCESS: 'git.sync-access',
  /** A verified push webhook was received (Phase 3: repository indexing). */
  PUSH_RECEIVED: 'git.push-received',
  /** Rename the Forgejo organization after a platform slug change. */
  RENAME_ORGANIZATION: 'git.rename-organization',
} as const;
export type GitJobName = (typeof GitJobName)[keyof typeof GitJobName];

export const DetectionJobName = {
  /** Index rule files of the repository's default branch into PostgreSQL + search. */
  INDEX_REPOSITORY: 'detection.index-repository',
  /** Rebuild the search documents of a repository (visibility, rename, transfer). */
  SYNC_REPOSITORY_SEARCH: 'detection.sync-repository-search',
  /** Remove a deleted repository from search. */
  DELETE_REPOSITORY_SEARCH: 'detection.delete-repository-search',
} as const;
export type DetectionJobName = (typeof DetectionJobName)[keyof typeof DetectionJobName];

export const ConversionJobName = {
  /** Run one queued conversion through the converter service and store the result. */
  RUN: 'conversion.run',
} as const;
export type ConversionJobName = (typeof ConversionJobName)[keyof typeof ConversionJobName];

export const DeploymentJobName = {
  /** Execute an approved DIRECT deployment through the provider adapter. */
  EXECUTE: 'deployment.execute',
  /** Verify, record and announce the outcome (DIRECT and CONNECTOR). */
  FINALIZE: 'deployment.finalize',
} as const;
export type DeploymentJobName = (typeof DeploymentJobName)[keyof typeof DeploymentJobName];

export const WebhookJobName = {
  /** Fan an event out to the organization's matching subscriptions. */
  DISPATCH: 'webhook.dispatch',
  /** Deliver one event to one subscription (retried with backoff). */
  DELIVER: 'webhook.deliver',
} as const;
export type WebhookJobName = (typeof WebhookJobName)[keyof typeof WebhookJobName];

export const ConnectorMaintenanceJobName = {
  /** Repeatable: connector health (heartbeats) and expired job leases. */
  MONITOR: 'connector.monitor',
  /** Run an integration health check for a DIRECT integration. */
  INTEGRATION_HEALTH: 'connector.integration-health',
} as const;
export type ConnectorMaintenanceJobName =
  (typeof ConnectorMaintenanceJobName)[keyof typeof ConnectorMaintenanceJobName];

export const CommercialJobName = {
  /** Repeatable: trials, past-due grace, cancellations, period roll-over (ADR-0017). */
  SUBSCRIPTION_LIFECYCLE: 'commercial.subscription-lifecycle',
  /** Repeatable: Redis API request counters → usage_records. */
  USAGE_FLUSH: 'commercial.usage-flush',
  /** Repeatable: repository storage per tenant from Git hosting. */
  STORAGE_METERING: 'commercial.storage-metering',
  /** Repeatable: delete audit records older than the plan's retention. */
  AUDIT_RETENTION: 'commercial.audit-retention',
} as const;
export type CommercialJobName = (typeof CommercialJobName)[keyof typeof CommercialJobName];
