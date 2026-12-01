-- CreateEnum
CREATE TYPE "integration_environment" AS ENUM ('PRODUCTION', 'STAGING', 'DEVELOPMENT');

-- CreateEnum
CREATE TYPE "integration_execution_mode" AS ENUM ('DIRECT', 'CONNECTOR');

-- CreateEnum
CREATE TYPE "integration_status" AS ENUM ('ACTIVE', 'DISABLED');

-- CreateEnum
CREATE TYPE "integration_health" AS ENUM ('UNKNOWN', 'HEALTHY', 'UNHEALTHY');

-- CreateEnum
CREATE TYPE "connector_status" AS ENUM ('ACTIVE', 'DISABLED');

-- CreateEnum
CREATE TYPE "connector_health" AS ENUM ('PENDING', 'ONLINE', 'DEGRADED', 'OFFLINE');

-- CreateEnum
CREATE TYPE "connector_instance_status" AS ENUM ('ACTIVE', 'REVOKED');

-- CreateEnum
CREATE TYPE "connector_job_type" AS ENUM ('RULE_VALIDATE', 'RULE_DEPLOY', 'RULE_DELETE', 'RULE_STATUS', 'INTEGRATION_HEALTH');

-- CreateEnum
CREATE TYPE "connector_job_status" AS ENUM ('QUEUED', 'LEASED', 'SUCCEEDED', 'FAILED');

-- CreateEnum
CREATE TYPE "deployment_action" AS ENUM ('DEPLOY', 'UNDEPLOY', 'ROLLBACK');

-- CreateEnum
CREATE TYPE "deployment_status" AS ENUM ('PENDING_APPROVAL', 'QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "approval_decision" AS ENUM ('APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "webhook_status" AS ENUM ('ACTIVE', 'DISABLED');

-- CreateEnum
CREATE TYPE "webhook_delivery_status" AS ENUM ('PENDING', 'SUCCEEDED', 'FAILED');

-- CreateTable
CREATE TABLE "integrations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "provider" VARCHAR(64) NOT NULL,
    "environment" "integration_environment" NOT NULL,
    "execution_mode" "integration_execution_mode" NOT NULL,
    "connector_id" UUID,
    "config" JSONB NOT NULL DEFAULT '{}',
    "status" "integration_status" NOT NULL DEFAULT 'ACTIVE',
    "health" "integration_health" NOT NULL DEFAULT 'UNKNOWN',
    "health_checked_at" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "integrations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "integration_credentials" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "integration_id" UUID NOT NULL,
    "kind" VARCHAR(32) NOT NULL,
    "ciphertext" TEXT NOT NULL,
    "kek_id" VARCHAR(32) NOT NULL,
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "rotated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "integration_credentials_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "integration_events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "integration_id" UUID NOT NULL,
    "type" VARCHAR(64) NOT NULL,
    "actor_user_id" UUID,
    "data" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "integration_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "connectors" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "description" VARCHAR(500),
    "status" "connector_status" NOT NULL DEFAULT 'ACTIVE',
    "health" "connector_health" NOT NULL DEFAULT 'PENDING',
    "last_seen_at" TIMESTAMPTZ(3),
    "health_changed_at" TIMESTAMPTZ(3),
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "connectors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "connector_enrollment_tokens" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "connector_id" UUID NOT NULL,
    "token_hash" CHAR(64) NOT NULL,
    "display_prefix" VARCHAR(16) NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "used_at" TIMESTAMPTZ(3),
    "used_by_instance_id" UUID,
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "connector_enrollment_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "connector_instances" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "connector_id" UUID NOT NULL,
    "hostname" VARCHAR(255) NOT NULL,
    "status" "connector_instance_status" NOT NULL DEFAULT 'ACTIVE',
    "cert_serial" VARCHAR(64) NOT NULL,
    "cert_fingerprint" CHAR(64) NOT NULL,
    "cert_not_after" TIMESTAMPTZ(3) NOT NULL,
    "agent_version" VARCHAR(32),
    "os" VARCHAR(32),
    "arch" VARCHAR(32),
    "last_heartbeat_at" TIMESTAMPTZ(3),
    "integration_health" JSONB NOT NULL DEFAULT '[]',
    "revoked_at" TIMESTAMPTZ(3),
    "revoked_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "connector_instances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "connector_jobs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "connector_id" UUID NOT NULL,
    "integration_id" UUID NOT NULL,
    "deployment_id" UUID,
    "type" "connector_job_type" NOT NULL,
    "status" "connector_job_status" NOT NULL DEFAULT 'QUEUED',
    "payload" JSONB NOT NULL DEFAULT '{}',
    "leased_by_instance_id" UUID,
    "lease_expires_at" TIMESTAMPTZ(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "max_attempts" INTEGER NOT NULL DEFAULT 3,
    "result" JSONB,
    "error_code" VARCHAR(100),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ(3),

    CONSTRAINT "connector_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "deployment_policies" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "production_approvals" INTEGER NOT NULL,
    "non_production_approvals" INTEGER NOT NULL,
    "allow_self_approval_non_production" BOOLEAN NOT NULL DEFAULT false,
    "allow_warning_rules" BOOLEAN NOT NULL DEFAULT false,
    "deployments_enabled" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updated_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "deployment_policies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "deployments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "integration_id" UUID NOT NULL,
    "action" "deployment_action" NOT NULL,
    "status" "deployment_status" NOT NULL,
    "environment" "integration_environment" NOT NULL,
    "execution_mode" "integration_execution_mode" NOT NULL,
    "repository_id" UUID NOT NULL,
    "rule_id" UUID NOT NULL,
    "rule_uid" VARCHAR(64) NOT NULL,
    "rule_name" VARCHAR(255) NOT NULL,
    "rule_severity" "rule_severity",
    "rule_description" TEXT,
    "commit_sha" VARCHAR(64) NOT NULL,
    "blob_sha" VARCHAR(64) NOT NULL,
    "dialect" VARCHAR(200) NOT NULL,
    "query_text" TEXT NOT NULL,
    "rollback_of_id" UUID,
    "required_approvals" INTEGER NOT NULL,
    "allow_self_approval" BOOLEAN NOT NULL,
    "requested_by_user_id" UUID,
    "idempotency_key" VARCHAR(128),
    "request_hash" CHAR(64) NOT NULL,
    "external_id" VARCHAR(255),
    "error_code" VARCHAR(100),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approved_at" TIMESTAMPTZ(3),
    "started_at" TIMESTAMPTZ(3),
    "completed_at" TIMESTAMPTZ(3),

    CONSTRAINT "deployments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "deployment_approvals" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "deployment_id" UUID NOT NULL,
    "approver_user_id" UUID NOT NULL,
    "decision" "approval_decision" NOT NULL,
    "comment" VARCHAR(1000),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "deployment_approvals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "deployment_logs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "deployment_id" UUID NOT NULL,
    "level" VARCHAR(8) NOT NULL,
    "event" VARCHAR(64) NOT NULL,
    "message" VARCHAR(1000) NOT NULL,
    "data" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "deployment_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "webhook_subscriptions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "url" VARCHAR(2048) NOT NULL,
    "description" VARCHAR(500),
    "events" TEXT[],
    "secret_ciphertext" TEXT NOT NULL,
    "status" "webhook_status" NOT NULL DEFAULT 'ACTIVE',
    "consecutive_failures" INTEGER NOT NULL DEFAULT 0,
    "disabled_reason" VARCHAR(64),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "webhook_subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "webhook_deliveries" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "subscription_id" UUID NOT NULL,
    "event_id" UUID NOT NULL,
    "event_type" VARCHAR(64) NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "webhook_delivery_status" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "response_status" INTEGER,
    "error_code" VARCHAR(100),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_attempt_at" TIMESTAMPTZ(3),
    "delivered_at" TIMESTAMPTZ(3),

    CONSTRAINT "webhook_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "integrations_tenant_id_connector_id_idx" ON "integrations"("tenant_id", "connector_id");

-- CreateIndex
CREATE UNIQUE INDEX "integrations_tenant_id_id_key" ON "integrations"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "integrations_tenant_id_organization_id_name_key" ON "integrations"("tenant_id", "organization_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "integration_credentials_tenant_id_id_key" ON "integration_credentials"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "integration_credentials_tenant_id_integration_id_key" ON "integration_credentials"("tenant_id", "integration_id");

-- CreateIndex
CREATE INDEX "integration_events_tenant_id_integration_id_created_at_idx" ON "integration_events"("tenant_id", "integration_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "integration_events_tenant_id_id_key" ON "integration_events"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "connectors_tenant_id_id_key" ON "connectors"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "connectors_tenant_id_organization_id_name_key" ON "connectors"("tenant_id", "organization_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "connector_enrollment_tokens_token_hash_key" ON "connector_enrollment_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "connector_enrollment_tokens_tenant_id_connector_id_idx" ON "connector_enrollment_tokens"("tenant_id", "connector_id");

-- CreateIndex
CREATE UNIQUE INDEX "connector_enrollment_tokens_tenant_id_id_key" ON "connector_enrollment_tokens"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "connector_instances_cert_fingerprint_key" ON "connector_instances"("cert_fingerprint");

-- CreateIndex
CREATE INDEX "connector_instances_tenant_id_connector_id_idx" ON "connector_instances"("tenant_id", "connector_id");

-- CreateIndex
CREATE UNIQUE INDEX "connector_instances_tenant_id_id_key" ON "connector_instances"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "connector_jobs_connector_id_status_created_at_idx" ON "connector_jobs"("connector_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "connector_jobs_tenant_id_deployment_id_idx" ON "connector_jobs"("tenant_id", "deployment_id");

-- CreateIndex
CREATE UNIQUE INDEX "connector_jobs_tenant_id_id_key" ON "connector_jobs"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "deployment_policies_tenant_id_id_key" ON "deployment_policies"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "deployment_policies_tenant_id_organization_id_key" ON "deployment_policies"("tenant_id", "organization_id");

-- CreateIndex
CREATE INDEX "deployments_tenant_id_organization_id_created_at_idx" ON "deployments"("tenant_id", "organization_id", "created_at");

-- CreateIndex
CREATE INDEX "deployments_tenant_id_integration_id_rule_uid_completed_at_idx" ON "deployments"("tenant_id", "integration_id", "rule_uid", "completed_at");

-- CreateIndex
CREATE UNIQUE INDEX "deployments_tenant_id_id_key" ON "deployments"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "deployments_tenant_id_requested_by_user_id_idempotency_key_key" ON "deployments"("tenant_id", "requested_by_user_id", "idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "deployment_approvals_tenant_id_id_key" ON "deployment_approvals"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "deployment_approvals_deployment_id_approver_user_id_key" ON "deployment_approvals"("deployment_id", "approver_user_id");

-- CreateIndex
CREATE INDEX "deployment_logs_tenant_id_deployment_id_created_at_idx" ON "deployment_logs"("tenant_id", "deployment_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "deployment_logs_tenant_id_id_key" ON "deployment_logs"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "webhook_subscriptions_tenant_id_organization_id_idx" ON "webhook_subscriptions"("tenant_id", "organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "webhook_subscriptions_tenant_id_id_key" ON "webhook_subscriptions"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "webhook_deliveries_tenant_id_subscription_id_created_at_idx" ON "webhook_deliveries"("tenant_id", "subscription_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "webhook_deliveries_tenant_id_id_key" ON "webhook_deliveries"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "webhook_deliveries_subscription_id_event_id_key" ON "webhook_deliveries"("subscription_id", "event_id");

-- AddForeignKey
ALTER TABLE "integrations" ADD CONSTRAINT "integrations_tenant_id_organization_id_fkey" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "organizations"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "integrations" ADD CONSTRAINT "integrations_tenant_id_connector_id_fkey" FOREIGN KEY ("tenant_id", "connector_id") REFERENCES "connectors"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "integration_credentials" ADD CONSTRAINT "integration_credentials_tenant_id_integration_id_fkey" FOREIGN KEY ("tenant_id", "integration_id") REFERENCES "integrations"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "integration_events" ADD CONSTRAINT "integration_events_tenant_id_integration_id_fkey" FOREIGN KEY ("tenant_id", "integration_id") REFERENCES "integrations"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "connectors" ADD CONSTRAINT "connectors_tenant_id_organization_id_fkey" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "organizations"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "connector_enrollment_tokens" ADD CONSTRAINT "connector_enrollment_tokens_tenant_id_connector_id_fkey" FOREIGN KEY ("tenant_id", "connector_id") REFERENCES "connectors"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "connector_instances" ADD CONSTRAINT "connector_instances_tenant_id_connector_id_fkey" FOREIGN KEY ("tenant_id", "connector_id") REFERENCES "connectors"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "connector_jobs" ADD CONSTRAINT "connector_jobs_tenant_id_connector_id_fkey" FOREIGN KEY ("tenant_id", "connector_id") REFERENCES "connectors"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "connector_jobs" ADD CONSTRAINT "connector_jobs_tenant_id_integration_id_fkey" FOREIGN KEY ("tenant_id", "integration_id") REFERENCES "integrations"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "connector_jobs" ADD CONSTRAINT "connector_jobs_tenant_id_deployment_id_fkey" FOREIGN KEY ("tenant_id", "deployment_id") REFERENCES "deployments"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deployment_policies" ADD CONSTRAINT "deployment_policies_tenant_id_organization_id_fkey" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "organizations"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deployments" ADD CONSTRAINT "deployments_tenant_id_organization_id_fkey" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "organizations"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deployments" ADD CONSTRAINT "deployments_tenant_id_integration_id_fkey" FOREIGN KEY ("tenant_id", "integration_id") REFERENCES "integrations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deployments" ADD CONSTRAINT "deployments_tenant_id_rollback_of_id_fkey" FOREIGN KEY ("tenant_id", "rollback_of_id") REFERENCES "deployments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deployment_approvals" ADD CONSTRAINT "deployment_approvals_tenant_id_deployment_id_fkey" FOREIGN KEY ("tenant_id", "deployment_id") REFERENCES "deployments"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deployment_logs" ADD CONSTRAINT "deployment_logs_tenant_id_deployment_id_fkey" FOREIGN KEY ("tenant_id", "deployment_id") REFERENCES "deployments"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_subscriptions" ADD CONSTRAINT "webhook_subscriptions_tenant_id_organization_id_fkey" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "organizations"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_tenant_id_subscription_id_fkey" FOREIGN KEY ("tenant_id", "subscription_id") REFERENCES "webhook_subscriptions"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ===========================================================================
-- Hand-written section (ADR-0015, ADR-0016)
-- ===========================================================================

-- ---- Tenant isolation: every Phase 5 table, tenant context for reads and writes
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'integrations', 'integration_credentials', 'integration_events',
    'connectors', 'connector_enrollment_tokens', 'connector_instances', 'connector_jobs',
    'deployment_policies', 'deployments', 'deployment_approvals', 'deployment_logs',
    'webhook_subscriptions', 'webhook_deliveries'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING ("tenant_id" = app_current_tenant_id()) WITH CHECK ("tenant_id" = app_current_tenant_id())',
      t || '_isolation', t
    );
  END LOOP;
END
$$;

-- ---- Connector gateway lookups before the tenant is known (ADR-0016).
-- Transaction-local values set by @sep/database (setConnectorLookup). Knowing
-- the value requires holding the client certificate / enrollment token.
CREATE FUNCTION app_connector_fingerprint() RETURNS text
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT NULLIF(current_setting('app.connector_fingerprint', true), '') $$;

CREATE FUNCTION app_connector_enrollment_hash() RETURNS text
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT NULLIF(current_setting('app.connector_enrollment_hash', true), '') $$;

CREATE POLICY "connector_instances_by_fingerprint" ON "connector_instances"
  FOR SELECT
  USING (app_connector_fingerprint() IS NOT NULL AND "cert_fingerprint" = app_connector_fingerprint());

CREATE POLICY "connector_enrollment_tokens_by_hash" ON "connector_enrollment_tokens"
  FOR SELECT
  USING (app_connector_enrollment_hash() IS NOT NULL AND "token_hash" = app_connector_enrollment_hash());

-- ---- Integrations
ALTER TABLE "integrations"
  ADD CONSTRAINT "integrations_provider_format" CHECK ("provider" ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  ADD CONSTRAINT "integrations_name_not_blank" CHECK (length(trim("name")) > 0),
  ADD CONSTRAINT "integrations_connector_mode" CHECK (("execution_mode" = 'CONNECTOR') = ("connector_id" IS NOT NULL)),
  ADD CONSTRAINT "integrations_config_object" CHECK (jsonb_typeof("config") = 'object'),
  ADD CONSTRAINT "integrations_version_positive" CHECK ("version" >= 1);

ALTER TABLE "integration_credentials"
  ADD CONSTRAINT "integration_credentials_kind_format" CHECK ("kind" ~ '^[a-z][a-z0-9_]{0,31}$'),
  ADD CONSTRAINT "integration_credentials_envelope" CHECK ("ciphertext" LIKE 'v1e:%' AND length("ciphertext") <= 16384),
  ADD CONSTRAINT "integration_credentials_kek_id_format" CHECK ("kek_id" ~ '^[A-Za-z0-9_-]{1,32}$');

ALTER TABLE "integration_events"
  ADD CONSTRAINT "integration_events_type_format" CHECK ("type" ~ '^[a-z][a-z0-9_.]{0,63}$'),
  ADD CONSTRAINT "integration_events_data_object" CHECK (jsonb_typeof("data") = 'object');

-- ---- Connectors
ALTER TABLE "connectors"
  ADD CONSTRAINT "connectors_name_not_blank" CHECK (length(trim("name")) > 0);

ALTER TABLE "connector_enrollment_tokens"
  ADD CONSTRAINT "connector_enrollment_tokens_hash_hex" CHECK ("token_hash" ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT "connector_enrollment_tokens_expiry" CHECK ("expires_at" > "created_at"),
  ADD CONSTRAINT "connector_enrollment_tokens_use" CHECK (("used_at" IS NULL) = ("used_by_instance_id" IS NULL));

ALTER TABLE "connector_instances"
  ADD CONSTRAINT "connector_instances_fingerprint_hex" CHECK ("cert_fingerprint" ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT "connector_instances_serial_hex" CHECK ("cert_serial" ~ '^[0-9a-f]{1,64}$'),
  ADD CONSTRAINT "connector_instances_revocation" CHECK (("status" = 'REVOKED') = ("revoked_at" IS NOT NULL)),
  ADD CONSTRAINT "connector_instances_health_array" CHECK (jsonb_typeof("integration_health") = 'array');

ALTER TABLE "connector_jobs"
  ADD CONSTRAINT "connector_jobs_attempts" CHECK ("attempts" >= 0 AND "max_attempts" BETWEEN 1 AND 10),
  ADD CONSTRAINT "connector_jobs_lease" CHECK (
    "status" <> 'LEASED' OR ("leased_by_instance_id" IS NOT NULL AND "lease_expires_at" IS NOT NULL)
  ),
  ADD CONSTRAINT "connector_jobs_deployment_required" CHECK (
    "type" NOT IN ('RULE_DEPLOY', 'RULE_DELETE') OR "deployment_id" IS NOT NULL
  ),
  ADD CONSTRAINT "connector_jobs_payload_object" CHECK (jsonb_typeof("payload") = 'object'),
  ADD CONSTRAINT "connector_jobs_completion" CHECK (
    ("status" IN ('SUCCEEDED', 'FAILED')) = ("completed_at" IS NOT NULL)
  );

-- ---- Deployment policy: production always needs a human approval and never
-- allows self-approval (master prompt §10).
ALTER TABLE "deployment_policies"
  ADD CONSTRAINT "deployment_policies_production_approvals" CHECK ("production_approvals" BETWEEN 1 AND 5),
  ADD CONSTRAINT "deployment_policies_non_production_approvals" CHECK ("non_production_approvals" BETWEEN 0 AND 5),
  ADD CONSTRAINT "deployment_policies_version_positive" CHECK ("version" >= 1);

ALTER TABLE "deployments"
  ADD CONSTRAINT "deployments_required_approvals" CHECK ("required_approvals" BETWEEN 0 AND 5),
  ADD CONSTRAINT "deployments_production_approval" CHECK (
    "environment" <> 'PRODUCTION' OR ("required_approvals" >= 1 AND NOT "allow_self_approval")
  ),
  ADD CONSTRAINT "deployments_rollback_link" CHECK (("action" = 'ROLLBACK') = ("rollback_of_id" IS NOT NULL)),
  ADD CONSTRAINT "deployments_dialect_format" CHECK (
    "dialect" ~ '^[a-z0-9][a-z0-9_-]{0,63}:[a-z0-9][a-z0-9_-]{0,63}(@[A-Za-z0-9][A-Za-z0-9._-]{0,31})?$'
  ),
  ADD CONSTRAINT "deployments_query_size" CHECK (length("query_text") <= 65536),
  ADD CONSTRAINT "deployments_hashes_hex" CHECK (
    "request_hash" ~ '^[0-9a-f]{64}$' AND "commit_sha" ~ '^[0-9a-f]{40,64}$' AND "blob_sha" ~ '^[0-9a-f]{40,64}$'
  ),
  ADD CONSTRAINT "deployments_idempotency_key_format" CHECK (
    "idempotency_key" IS NULL OR "idempotency_key" ~ '^[A-Za-z0-9._:-]{1,128}$'
  ),
  ADD CONSTRAINT "deployments_attempts_non_negative" CHECK ("attempts" >= 0),
  ADD CONSTRAINT "deployments_completion" CHECK (
    ("status" IN ('SUCCEEDED', 'FAILED', 'REJECTED', 'CANCELLED')) = ("completed_at" IS NOT NULL)
  );

ALTER TABLE "deployment_logs"
  ADD CONSTRAINT "deployment_logs_level" CHECK ("level" IN ('info', 'warn', 'error')),
  ADD CONSTRAINT "deployment_logs_event_format" CHECK ("event" ~ '^[a-z][a-z0-9_.]{0,63}$'),
  ADD CONSTRAINT "deployment_logs_data_object" CHECK (jsonb_typeof("data") = 'object');

-- Defence in depth for the approval workflow: the database refuses a
-- deployment that leaves PENDING_APPROVAL without enough approvals from
-- people other than the requester (unless self-approval is allowed), refuses
-- self-approval rows, and refuses transitions out of final states.
CREATE FUNCTION deployments_enforce_workflow() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
DECLARE
  approved integer;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD."status" IN ('SUCCEEDED', 'FAILED', 'REJECTED', 'CANCELLED')
     AND NEW."status" IS DISTINCT FROM OLD."status" THEN
    RAISE EXCEPTION 'deployment % is final (%)', OLD."id", OLD."status" USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND (
       NEW."required_approvals" IS DISTINCT FROM OLD."required_approvals"
    OR NEW."allow_self_approval" IS DISTINCT FROM OLD."allow_self_approval"
    OR NEW."environment" IS DISTINCT FROM OLD."environment"
    OR NEW."query_text" IS DISTINCT FROM OLD."query_text"
    OR NEW."integration_id" IS DISTINCT FROM OLD."integration_id"
    OR NEW."requested_by_user_id" IS DISTINCT FROM OLD."requested_by_user_id") THEN
    RAISE EXCEPTION 'deployment % snapshot is immutable', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."status" IN ('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED')
     AND (TG_OP = 'INSERT' OR OLD."status" = 'PENDING_APPROVAL') THEN
    SELECT count(*) INTO approved
      FROM "deployment_approvals" a
     WHERE a."tenant_id" = NEW."tenant_id"
       AND a."deployment_id" = NEW."id"
       AND a."decision" = 'APPROVED'
       AND (NEW."allow_self_approval" OR a."approver_user_id" IS DISTINCT FROM NEW."requested_by_user_id");
    IF approved < NEW."required_approvals" THEN
      RAISE EXCEPTION 'deployment % has % of % required approvals', NEW."id", approved, NEW."required_approvals"
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER "deployments_enforce_workflow"
  BEFORE INSERT OR UPDATE ON "deployments"
  FOR EACH ROW EXECUTE FUNCTION deployments_enforce_workflow();

CREATE FUNCTION deployment_approvals_enforce() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
DECLARE
  d record;
BEGIN
  SELECT "status", "requested_by_user_id", "allow_self_approval" INTO d
    FROM "deployments"
   WHERE "tenant_id" = NEW."tenant_id" AND "id" = NEW."deployment_id";
  IF NOT FOUND THEN
    RAISE EXCEPTION 'deployment not found' USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF d."status" <> 'PENDING_APPROVAL' THEN
    RAISE EXCEPTION 'deployment is not awaiting approval' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT d."allow_self_approval" AND NEW."approver_user_id" IS NOT DISTINCT FROM d."requested_by_user_id" THEN
    RAISE EXCEPTION 'requester cannot approve their own deployment' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER "deployment_approvals_enforce"
  BEFORE INSERT ON "deployment_approvals"
  FOR EACH ROW EXECUTE FUNCTION deployment_approvals_enforce();

-- ---- Webhooks
ALTER TABLE "webhook_subscriptions"
  ADD CONSTRAINT "webhook_subscriptions_url" CHECK ("url" ~ '^https?://' AND length("url") <= 2048),
  ADD CONSTRAINT "webhook_subscriptions_events" CHECK (cardinality("events") BETWEEN 1 AND 20),
  ADD CONSTRAINT "webhook_subscriptions_secret_envelope" CHECK ("secret_ciphertext" LIKE 'v1e:%'),
  ADD CONSTRAINT "webhook_subscriptions_failures" CHECK ("consecutive_failures" >= 0),
  ADD CONSTRAINT "webhook_subscriptions_disabled_reason" CHECK (("status" = 'DISABLED') = ("disabled_reason" IS NOT NULL)),
  ADD CONSTRAINT "webhook_subscriptions_version_positive" CHECK ("version" >= 1);

ALTER TABLE "webhook_deliveries"
  ADD CONSTRAINT "webhook_deliveries_attempts" CHECK ("attempts" >= 0),
  ADD CONSTRAINT "webhook_deliveries_event_type_format" CHECK ("event_type" ~ '^[a-z][a-z0-9_.]{0,63}$'),
  ADD CONSTRAINT "webhook_deliveries_delivered" CHECK (("status" = 'SUCCEEDED') = ("delivered_at" IS NOT NULL));

-- ---- Append-only history for the runtime role
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sep_app') THEN
    REVOKE UPDATE, DELETE ON TABLE "integration_events" FROM sep_app;
    REVOKE UPDATE, DELETE ON TABLE "deployment_logs" FROM sep_app;
    REVOKE UPDATE, DELETE ON TABLE "deployment_approvals" FROM sep_app;
  END IF;
END
$$;

-- ---- RBAC catalogue additions (packages/shared-types/src/rbac.ts)
INSERT INTO "permissions" ("key", "description") VALUES
  ('integration.read', 'View SIEM/XDR integrations and their health'),
  ('connector.read', 'View connector agents and their health'),
  ('connector.manage', 'Manage connector agents, enrollment tokens and instances'),
  ('deployment.read', 'View deployments and the deployment policy'),
  ('deployment.approve', 'Approve or reject rule deployments'),
  ('deployment_policy.manage', 'Manage the organization deployment policy'),
  ('webhook.read', 'View webhook subscriptions and deliveries'),
  ('webhook.manage', 'Manage webhook subscriptions')
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "roles" ("key", "name", "description", "scope", "is_system") VALUES
  ('organization.deployment_approver', 'Deployment approver', 'Reviews and approves rule deployments in one organization', 'ORGANIZATION', true)
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "role_permissions" ("role_key", "permission_key") VALUES
  ('tenant.owner', 'integration.read'),
  ('tenant.owner', 'connector.read'),
  ('tenant.owner', 'connector.manage'),
  ('tenant.owner', 'deployment.read'),
  ('tenant.owner', 'deployment.approve'),
  ('tenant.owner', 'deployment_policy.manage'),
  ('tenant.owner', 'webhook.read'),
  ('tenant.owner', 'webhook.manage'),
  ('tenant.admin', 'integration.read'),
  ('tenant.admin', 'connector.read'),
  ('tenant.admin', 'connector.manage'),
  ('tenant.admin', 'deployment.read'),
  ('tenant.admin', 'deployment.approve'),
  ('tenant.admin', 'deployment_policy.manage'),
  ('tenant.admin', 'webhook.read'),
  ('tenant.admin', 'webhook.manage'),
  ('organization.admin', 'integration.read'),
  ('organization.admin', 'connector.read'),
  ('organization.admin', 'connector.manage'),
  ('organization.admin', 'deployment.read'),
  ('organization.admin', 'deployment.approve'),
  ('organization.admin', 'deployment_policy.manage'),
  ('organization.admin', 'webhook.read'),
  ('organization.admin', 'webhook.manage'),
  ('organization.member', 'integration.read'),
  ('organization.member', 'connector.read'),
  ('organization.member', 'deployment.read'),
  ('organization.deployment_approver', 'organization.read'),
  ('organization.deployment_approver', 'repository.read'),
  ('organization.deployment_approver', 'integration.read'),
  ('organization.deployment_approver', 'connector.read'),
  ('organization.deployment_approver', 'deployment.read'),
  ('organization.deployment_approver', 'deployment.approve')
ON CONFLICT DO NOTHING;
