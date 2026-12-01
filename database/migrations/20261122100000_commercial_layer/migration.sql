-- CreateEnum
CREATE TYPE "user_kind" AS ENUM ('HUMAN', 'SERVICE_ACCOUNT');

-- CreateEnum
CREATE TYPE "git_instance_status" AS ENUM ('ACTIVE', 'DISABLED');

-- CreateEnum
CREATE TYPE "plan_status" AS ENUM ('ACTIVE', 'RETIRED');

-- CreateEnum
CREATE TYPE "subscription_status" AS ENUM ('TRIALING', 'ACTIVE', 'PAST_DUE', 'CANCELED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "service_account_status" AS ENUM ('ACTIVE', 'DISABLED');

-- CreateEnum
CREATE TYPE "sso_connection_status" AS ENUM ('ACTIVE', 'DISABLED');

-- AlterTable
ALTER TABLE "git_instances" ADD COLUMN     "checked_at" TIMESTAMPTZ(3),
ADD COLUMN     "ssh_host" VARCHAR(255),
ADD COLUMN     "ssh_port" INTEGER,
ADD COLUMN     "status" "git_instance_status" NOT NULL DEFAULT 'ACTIVE';

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "kind" "user_kind" NOT NULL DEFAULT 'HUMAN',
ADD COLUMN     "sessions_revoked_before" TIMESTAMPTZ(3);

-- CreateTable
CREATE TABLE "git_instance_credentials" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "git_instance_id" UUID NOT NULL,
    "username" VARCHAR(40) NOT NULL,
    "kind" VARCHAR(16) NOT NULL,
    "ciphertext" TEXT NOT NULL,
    "kek_id" VARCHAR(32) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "rotated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "git_instance_credentials_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_operators" (
    "user_id" UUID NOT NULL,
    "note" VARCHAR(200),
    "granted_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "platform_operators_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "plans" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "key" VARCHAR(64) NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "description" VARCHAR(500),
    "status" "plan_status" NOT NULL DEFAULT 'ACTIVE',
    "is_public" BOOLEAN NOT NULL DEFAULT true,
    "is_fallback" BOOLEAN NOT NULL DEFAULT false,
    "trial_days" INTEGER NOT NULL DEFAULT 0,
    "price_monthly_cents" INTEGER,
    "currency" CHAR(3),
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "plan_entitlements" (
    "plan_id" UUID NOT NULL,
    "feature_key" VARCHAR(64) NOT NULL,
    "value" BIGINT NOT NULL,

    CONSTRAINT "plan_entitlements_pkey" PRIMARY KEY ("plan_id","feature_key")
);

-- CreateTable
CREATE TABLE "subscriptions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "plan_id" UUID NOT NULL,
    "status" "subscription_status" NOT NULL,
    "provider" VARCHAR(32) NOT NULL,
    "provider_customer_ref" VARCHAR(255),
    "provider_subscription_ref" VARCHAR(255),
    "current_period_start" TIMESTAMPTZ(3) NOT NULL,
    "current_period_end" TIMESTAMPTZ(3) NOT NULL,
    "trial_ends_at" TIMESTAMPTZ(3),
    "past_due_since" TIMESTAMPTZ(3),
    "cancel_at_period_end" BOOLEAN NOT NULL DEFAULT false,
    "requested_plan_id" UUID,
    "ended_at" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "entitlement_overrides" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "feature_key" VARCHAR(64) NOT NULL,
    "value" BIGINT NOT NULL,
    "reason" VARCHAR(500) NOT NULL,
    "contract_ref" VARCHAR(100),
    "expires_at" TIMESTAMPTZ(3),
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "entitlement_overrides_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "usage_records" (
    "tenant_id" UUID NOT NULL,
    "metric" VARCHAR(64) NOT NULL,
    "period_start" DATE NOT NULL,
    "quantity" BIGINT NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "usage_records_pkey" PRIMARY KEY ("tenant_id","metric","period_start")
);

-- CreateTable
CREATE TABLE "billing_events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "provider" VARCHAR(32) NOT NULL,
    "external_event_id" VARCHAR(255) NOT NULL,
    "type" VARCHAR(64) NOT NULL,
    "subscription_id" UUID,
    "outcome" VARCHAR(32) NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "billing_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "service_accounts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "description" VARCHAR(500),
    "status" "service_account_status" NOT NULL DEFAULT 'ACTIVE',
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "service_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "api_keys" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "service_account_id" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "key_hash" CHAR(64) NOT NULL,
    "display_prefix" VARCHAR(16) NOT NULL,
    "expires_at" TIMESTAMPTZ(3),
    "last_used_at" TIMESTAMPTZ(3),
    "revoked_at" TIMESTAMPTZ(3),
    "rotated_from_id" UUID,
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "api_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tenant_sso_connections" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "protocol" VARCHAR(16) NOT NULL,
    "alias" VARCHAR(64) NOT NULL,
    "display_name" VARCHAR(100) NOT NULL,
    "idp_entity_id" VARCHAR(512) NOT NULL,
    "sso_url" VARCHAR(2048) NOT NULL,
    "signing_certificate" TEXT NOT NULL,
    "name_id_format" VARCHAR(128) NOT NULL,
    "allowed_domains" TEXT[],
    "enforced" BOOLEAN NOT NULL DEFAULT false,
    "owner_bypass" BOOLEAN NOT NULL DEFAULT true,
    "status" "sso_connection_status" NOT NULL DEFAULT 'ACTIVE',
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "tenant_sso_connections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scim_tokens" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "token_hash" CHAR(64) NOT NULL,
    "display_prefix" VARCHAR(16) NOT NULL,
    "expires_at" TIMESTAMPTZ(3),
    "last_used_at" TIMESTAMPTZ(3),
    "revoked_at" TIMESTAMPTZ(3),
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "scim_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scim_users" (
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "scim_user_name" VARCHAR(255) NOT NULL,
    "external_id" VARCHAR(255),
    "idp_user_id" VARCHAR(255) NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "attributes" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "scim_users_pkey" PRIMARY KEY ("tenant_id","user_id")
);

-- CreateTable
CREATE TABLE "scim_groups" (
    "tenant_id" UUID NOT NULL,
    "team_id" UUID NOT NULL,
    "external_id" VARCHAR(255),
    "display_name" VARCHAR(255) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "scim_groups_pkey" PRIMARY KEY ("tenant_id","team_id")
);

-- CreateTable
CREATE TABLE "tenant_security_policies" (
    "tenant_id" UUID NOT NULL,
    "require_mfa" BOOLEAN NOT NULL DEFAULT false,
    "accepted_acr" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "version" INTEGER NOT NULL DEFAULT 1,
    "updated_by_user_id" UUID,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "tenant_security_policies_pkey" PRIMARY KEY ("tenant_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "git_instance_credentials_git_instance_id_key" ON "git_instance_credentials"("git_instance_id");

-- CreateIndex
CREATE UNIQUE INDEX "plans_key_key" ON "plans"("key");

-- CreateIndex
CREATE INDEX "subscriptions_tenant_id_created_at_idx" ON "subscriptions"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "subscriptions_tenant_id_id_key" ON "subscriptions"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "entitlement_overrides_tenant_id_id_key" ON "entitlement_overrides"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "entitlement_overrides_tenant_id_feature_key_key" ON "entitlement_overrides"("tenant_id", "feature_key");

-- CreateIndex
CREATE UNIQUE INDEX "billing_events_provider_external_event_id_key" ON "billing_events"("provider", "external_event_id");

-- CreateIndex
CREATE UNIQUE INDEX "service_accounts_user_id_key" ON "service_accounts"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "service_accounts_tenant_id_id_key" ON "service_accounts"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "service_accounts_tenant_id_name_key" ON "service_accounts"("tenant_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "service_accounts_tenant_id_user_id_key" ON "service_accounts"("tenant_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "api_keys_key_hash_key" ON "api_keys"("key_hash");

-- CreateIndex
CREATE INDEX "api_keys_tenant_id_service_account_id_idx" ON "api_keys"("tenant_id", "service_account_id");

-- CreateIndex
CREATE UNIQUE INDEX "api_keys_tenant_id_id_key" ON "api_keys"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_sso_connections_tenant_id_key" ON "tenant_sso_connections"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_sso_connections_alias_key" ON "tenant_sso_connections"("alias");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_sso_connections_tenant_id_id_key" ON "tenant_sso_connections"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "scim_tokens_token_hash_key" ON "scim_tokens"("token_hash");

-- CreateIndex
CREATE UNIQUE INDEX "scim_tokens_tenant_id_id_key" ON "scim_tokens"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "scim_users_tenant_id_scim_user_name_key" ON "scim_users"("tenant_id", "scim_user_name");

-- CreateIndex
CREATE UNIQUE INDEX "scim_groups_tenant_id_display_name_key" ON "scim_groups"("tenant_id", "display_name");

-- AddForeignKey
ALTER TABLE "git_instance_credentials" ADD CONSTRAINT "git_instance_credentials_git_instance_id_fkey" FOREIGN KEY ("git_instance_id") REFERENCES "git_instances"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "platform_operators" ADD CONSTRAINT "platform_operators_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "plan_entitlements" ADD CONSTRAINT "plan_entitlements_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "plans"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_requested_plan_id_fkey" FOREIGN KEY ("requested_plan_id") REFERENCES "plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "entitlement_overrides" ADD CONSTRAINT "entitlement_overrides_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "usage_records" ADD CONSTRAINT "usage_records_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_accounts" ADD CONSTRAINT "service_accounts_tenant_id_user_id_fkey" FOREIGN KEY ("tenant_id", "user_id") REFERENCES "tenant_members"("tenant_id", "user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_tenant_id_service_account_id_fkey" FOREIGN KEY ("tenant_id", "service_account_id") REFERENCES "service_accounts"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_sso_connections" ADD CONSTRAINT "tenant_sso_connections_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scim_tokens" ADD CONSTRAINT "scim_tokens_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scim_users" ADD CONSTRAINT "scim_users_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scim_groups" ADD CONSTRAINT "scim_groups_tenant_id_team_id_fkey" FOREIGN KEY ("tenant_id", "team_id") REFERENCES "teams"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_security_policies" ADD CONSTRAINT "tenant_security_policies_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ===========================================================================
-- Hand-written section (ADR-0017, ADR-0018, ADR-0019)
-- ===========================================================================

-- ---- Tenant isolation
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'subscriptions', 'entitlement_overrides', 'usage_records', 'service_accounts', 'api_keys',
    'tenant_sso_connections', 'scim_tokens', 'scim_users', 'scim_groups', 'tenant_security_policies'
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

-- ---- Lookups before the tenant is known (pattern from ADR-0016): SELECT
-- only, keyed by transaction-local values derived from a presented secret.
CREATE FUNCTION app_api_key_hash() RETURNS text
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT NULLIF(current_setting('app.api_key_hash', true), '') $$;
CREATE FUNCTION app_scim_token_hash() RETURNS text
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT NULLIF(current_setting('app.scim_token_hash', true), '') $$;
CREATE FUNCTION app_billing_subscription_ref() RETURNS text
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT NULLIF(current_setting('app.billing_subscription_ref', true), '') $$;

CREATE POLICY "api_keys_by_hash" ON "api_keys" FOR SELECT
  USING (app_api_key_hash() IS NOT NULL AND "key_hash" = app_api_key_hash());
CREATE POLICY "scim_tokens_by_hash" ON "scim_tokens" FOR SELECT
  USING (app_scim_token_hash() IS NOT NULL AND "token_hash" = app_scim_token_hash());
CREATE POLICY "subscriptions_by_provider_ref" ON "subscriptions" FOR SELECT
  USING (app_billing_subscription_ref() IS NOT NULL AND "provider_subscription_ref" = app_billing_subscription_ref());

-- ---- Plans
ALTER TABLE "plans"
  ADD CONSTRAINT "plans_key_format" CHECK ("key" ~ '^[a-z][a-z0-9-]{1,63}$'),
  ADD CONSTRAINT "plans_trial_days" CHECK ("trial_days" BETWEEN 0 AND 90),
  ADD CONSTRAINT "plans_price" CHECK ("price_monthly_cents" IS NULL OR "price_monthly_cents" >= 0),
  ADD CONSTRAINT "plans_currency" CHECK ("currency" IS NULL OR "currency" ~ '^[A-Z]{3}$');
CREATE UNIQUE INDEX "plans_single_fallback" ON "plans" ("is_fallback") WHERE "is_fallback";
ALTER TABLE "plan_entitlements"
  ADD CONSTRAINT "plan_entitlements_key_format" CHECK ("feature_key" ~ '^[a-z][a-z0-9_.]{1,63}$'),
  ADD CONSTRAINT "plan_entitlements_value" CHECK ("value" >= -1);

-- ---- Subscriptions: one non-terminal subscription per tenant; status invariants
CREATE UNIQUE INDEX "subscriptions_one_current_per_tenant" ON "subscriptions" ("tenant_id")
  WHERE "status" IN ('TRIALING', 'ACTIVE', 'PAST_DUE');
CREATE INDEX "subscriptions_provider_ref_idx" ON "subscriptions" ("provider", "provider_subscription_ref");
ALTER TABLE "subscriptions"
  ADD CONSTRAINT "subscriptions_period" CHECK ("current_period_end" > "current_period_start"),
  ADD CONSTRAINT "subscriptions_provider_format" CHECK ("provider" ~ '^[a-z][a-z0-9-]{1,31}$'),
  ADD CONSTRAINT "subscriptions_trial" CHECK ("status" <> 'TRIALING' OR "trial_ends_at" IS NOT NULL),
  ADD CONSTRAINT "subscriptions_past_due" CHECK (("status" = 'PAST_DUE') = ("past_due_since" IS NOT NULL)),
  ADD CONSTRAINT "subscriptions_ended" CHECK (("status" IN ('CANCELED', 'EXPIRED')) = ("ended_at" IS NOT NULL)),
  ADD CONSTRAINT "subscriptions_version_positive" CHECK ("version" >= 1);

ALTER TABLE "entitlement_overrides"
  ADD CONSTRAINT "entitlement_overrides_key_format" CHECK ("feature_key" ~ '^[a-z][a-z0-9_.]{1,63}$'),
  ADD CONSTRAINT "entitlement_overrides_value" CHECK ("value" >= -1),
  ADD CONSTRAINT "entitlement_overrides_reason" CHECK (length(trim("reason")) > 0);

ALTER TABLE "usage_records"
  ADD CONSTRAINT "usage_records_metric_format" CHECK ("metric" ~ '^[a-z][a-z0-9_.]{1,63}$'),
  ADD CONSTRAINT "usage_records_quantity" CHECK ("quantity" >= 0),
  ADD CONSTRAINT "usage_records_month" CHECK (extract(day FROM "period_start") = 1);

ALTER TABLE "billing_events"
  ADD CONSTRAINT "billing_events_provider_format" CHECK ("provider" ~ '^[a-z][a-z0-9-]{1,31}$');

-- ---- Service accounts and API keys
ALTER TABLE "service_accounts"
  ADD CONSTRAINT "service_accounts_name_not_blank" CHECK (length(trim("name")) > 0);
ALTER TABLE "api_keys"
  ADD CONSTRAINT "api_keys_hash_hex" CHECK ("key_hash" ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT "api_keys_name_not_blank" CHECK (length(trim("name")) > 0);

-- Service-account users never sign in through the IdP, never operate the
-- platform, are bound to exactly one tenant and never own it.
CREATE FUNCTION users_enforce_kind() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
DECLARE
  k user_kind;
BEGIN
  SELECT "kind" INTO k FROM "users" WHERE "id" = NEW."user_id";
  IF TG_TABLE_NAME = 'service_accounts' THEN
    IF k IS DISTINCT FROM 'SERVICE_ACCOUNT' THEN
      RAISE EXCEPTION 'service account must reference a SERVICE_ACCOUNT user' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF TG_TABLE_NAME = 'member_roles' THEN
    IF k = 'SERVICE_ACCOUNT' AND NEW."role_key" = 'tenant.owner' THEN
      RAISE EXCEPTION 'service accounts cannot own a tenant' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF k = 'SERVICE_ACCOUNT' THEN
    RAISE EXCEPTION '% is not allowed for service accounts', TG_TABLE_NAME USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER "service_accounts_user_kind" BEFORE INSERT OR UPDATE ON "service_accounts"
  FOR EACH ROW EXECUTE FUNCTION users_enforce_kind();
CREATE TRIGGER "external_identities_user_kind" BEFORE INSERT OR UPDATE ON "external_identities"
  FOR EACH ROW EXECUTE FUNCTION users_enforce_kind();
CREATE TRIGGER "platform_operators_user_kind" BEFORE INSERT OR UPDATE ON "platform_operators"
  FOR EACH ROW EXECUTE FUNCTION users_enforce_kind();
CREATE TRIGGER "member_roles_service_account_owner" BEFORE INSERT OR UPDATE ON "member_roles"
  FOR EACH ROW WHEN (NEW."user_id" IS NOT NULL) EXECUTE FUNCTION users_enforce_kind();

-- A service-account user may belong to one tenant only.
CREATE FUNCTION tenant_members_service_account_single_tenant() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
BEGIN
  IF (SELECT "kind" FROM "users" WHERE "id" = NEW."user_id") = 'SERVICE_ACCOUNT'
     AND EXISTS (SELECT 1 FROM "tenant_members" WHERE "user_id" = NEW."user_id" AND "tenant_id" <> NEW."tenant_id") THEN
    RAISE EXCEPTION 'service accounts belong to exactly one tenant' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE POLICY "tenant_members_definer_read" ON "tenant_members" FOR SELECT TO CURRENT_USER USING (true);
CREATE TRIGGER "tenant_members_service_account_single_tenant" BEFORE INSERT OR UPDATE ON "tenant_members"
  FOR EACH ROW EXECUTE FUNCTION tenant_members_service_account_single_tenant();

-- ---- SSO, SCIM, security policy
ALTER TABLE "tenant_sso_connections"
  ADD CONSTRAINT "tenant_sso_connections_protocol" CHECK ("protocol" = 'SAML'),
  ADD CONSTRAINT "tenant_sso_connections_alias" CHECK ("alias" ~ '^sso-[a-z0-9-]{4,60}$'),
  ADD CONSTRAINT "tenant_sso_connections_sso_url" CHECK ("sso_url" ~ '^https://'),
  ADD CONSTRAINT "tenant_sso_connections_certificate" CHECK ("signing_certificate" LIKE '-----BEGIN CERTIFICATE-----%'),
  ADD CONSTRAINT "tenant_sso_connections_version" CHECK ("version" >= 1);
ALTER TABLE "scim_tokens"
  ADD CONSTRAINT "scim_tokens_hash_hex" CHECK ("token_hash" ~ '^[0-9a-f]{64}$');
ALTER TABLE "scim_users"
  ADD CONSTRAINT "scim_users_attributes_object" CHECK (jsonb_typeof("attributes") = 'object');
ALTER TABLE "tenant_security_policies"
  ADD CONSTRAINT "tenant_security_policies_version" CHECK ("version" >= 1),
  ADD CONSTRAINT "tenant_security_policies_acr" CHECK (cardinality("accepted_acr") <= 10);

-- ---- Git instances
ALTER TABLE "git_instances"
  ADD CONSTRAINT "git_instances_ssh_port" CHECK ("ssh_port" IS NULL OR "ssh_port" BETWEEN 1 AND 65535);
ALTER TABLE "git_instance_credentials"
  ADD CONSTRAINT "git_instance_credentials_kind" CHECK ("kind" IN ('token', 'password')),
  ADD CONSTRAINT "git_instance_credentials_envelope" CHECK ("ciphertext" LIKE 'v1e:%');

-- ---- Platform operators: read-only for the runtime role (granted by operators
-- with database access, scripts/platform-operator.sh).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sep_app') THEN
    REVOKE INSERT, UPDATE, DELETE ON TABLE "platform_operators" FROM sep_app;
  END IF;
END
$$;

-- ---- Cross-tenant maintenance (worker): narrow SECURITY DEFINER functions.
CREATE POLICY "tenants_maintenance_read" ON "tenants" FOR SELECT TO CURRENT_USER USING (true);
CREATE POLICY "audit_logs_retention_delete" ON "audit_logs" FOR DELETE TO CURRENT_USER USING (true);
CREATE POLICY "audit_logs_maintenance_read" ON "audit_logs" FOR SELECT TO CURRENT_USER USING (true);

/** Pages through tenant ids (worker jobs: lifecycle, metering, retention). */
CREATE FUNCTION app_tenant_ids(after_id uuid, page_size integer)
  RETURNS TABLE (tenant_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT t."id" FROM "tenants" t
     WHERE after_id IS NULL OR t."id" > after_id
     ORDER BY t."id"
     LIMIT LEAST(GREATEST(page_size, 1), 1000)
  $$;

/** Tenant id for a workspace slug (platform operators). */
CREATE FUNCTION app_tenant_id_by_slug(p_slug text)
  RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$ SELECT t."id" FROM "tenants" t WHERE t."slug" = lower(p_slug) $$;

/** Deletes a tenant's audit records older than p_before; never younger than 30 days. */
CREATE FUNCTION app_purge_audit_logs(p_tenant uuid, p_before timestamptz)
  RETURNS bigint
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
DECLARE
  removed bigint;
BEGIN
  IF p_tenant IS NULL OR p_before IS NULL OR p_before > now() - interval '30 days' THEN
    RAISE EXCEPTION 'audit retention must keep at least 30 days' USING ERRCODE = 'check_violation';
  END IF;
  DELETE FROM "audit_logs" WHERE "tenant_id" = p_tenant AND "created_at" < p_before;
  GET DIAGNOSTICS removed = ROW_COUNT;
  RETURN removed;
END
$$;

REVOKE ALL ON FUNCTION app_tenant_ids(uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_tenant_id_by_slug(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_purge_audit_logs(uuid, timestamptz) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sep_app') THEN
    GRANT EXECUTE ON FUNCTION app_tenant_ids(uuid, integer) TO sep_app;
    GRANT EXECUTE ON FUNCTION app_tenant_id_by_slug(text) TO sep_app;
    GRANT EXECUTE ON FUNCTION app_purge_audit_logs(uuid, timestamptz) TO sep_app;
  END IF;
END
$$;

-- ---- Plan catalogue (data, changeable by platform operators; ADR-0017)
INSERT INTO "plans" ("key", "name", "description", "is_public", "is_fallback", "trial_days", "price_monthly_cents", "currency", "sort_order", "updated_at") VALUES
  ('community', 'Community', 'Individuals and small teams getting started', true, true, 0, 0, 'USD', 10, now()),
  ('team', 'Team', 'SOC and detection-engineering teams', true, false, 14, 4900, 'USD', 20, now()),
  ('enterprise', 'Enterprise', 'Large organizations: SSO, SCIM, dedicated Git hosting, contract terms', true, false, 0, NULL, NULL, 30, now());

INSERT INTO "plan_entitlements" ("plan_id", "feature_key", "value")
SELECT p."id", e.key, e.value
  FROM "plans" p
  JOIN (VALUES
    ('community', 'seats.max', 5), ('community', 'repositories.private.max', 10),
    ('community', 'conversions.monthly', 200), ('community', 'api.requests.monthly', 100000),
    ('community', 'storage.bytes', 1073741824), ('community', 'integrations.max', 2),
    ('community', 'connectors.max', 1), ('community', 'audit.retention_days', 30),
    ('community', 'sso.enterprise', 0), ('community', 'identity.scim', 0),
    ('community', 'security.mfa_enforcement', 0), ('community', 'git.dedicated_instance', 0),
    ('community', 'deployments.advanced', 0), ('community', 'api.service_accounts', 0),
    ('team', 'seats.max', 50), ('team', 'repositories.private.max', 200),
    ('team', 'conversions.monthly', 10000), ('team', 'api.requests.monthly', 2000000),
    ('team', 'storage.bytes', 53687091200), ('team', 'integrations.max', 20),
    ('team', 'connectors.max', 10), ('team', 'audit.retention_days', 365),
    ('team', 'sso.enterprise', 0), ('team', 'identity.scim', 0),
    ('team', 'security.mfa_enforcement', 1), ('team', 'git.dedicated_instance', 0),
    ('team', 'deployments.advanced', 1), ('team', 'api.service_accounts', 20),
    ('enterprise', 'seats.max', -1), ('enterprise', 'repositories.private.max', -1),
    ('enterprise', 'conversions.monthly', -1), ('enterprise', 'api.requests.monthly', -1),
    ('enterprise', 'storage.bytes', -1), ('enterprise', 'integrations.max', -1),
    ('enterprise', 'connectors.max', -1), ('enterprise', 'audit.retention_days', 2555),
    ('enterprise', 'sso.enterprise', 1), ('enterprise', 'identity.scim', 1),
    ('enterprise', 'security.mfa_enforcement', 1), ('enterprise', 'git.dedicated_instance', 1),
    ('enterprise', 'deployments.advanced', 1), ('enterprise', 'api.service_accounts', -1)
  ) AS e(plan_key, key, value) ON e.plan_key = p."key";

-- ---- Backfill: every existing tenant gets a subscription (migrations run as
-- the owner role; RLS is forced, so set each tenant context explicitly).
DO $$
DECLARE
  t record;
BEGIN
  FOR t IN SELECT "id", "kind" FROM "tenants" LOOP
    PERFORM set_config('app.tenant_id', t."id"::text, true);
    INSERT INTO "subscriptions" ("tenant_id", "plan_id", "status", "provider", "current_period_start", "current_period_end", "updated_at")
    SELECT t."id", p."id", 'ACTIVE', 'manual', date_trunc('month', now()), date_trunc('month', now()) + interval '1 month', now()
      FROM "plans" p
     WHERE p."key" = CASE WHEN t."kind" = 'INDIVIDUAL' THEN 'community' ELSE 'team' END;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END
$$;

-- ---- RBAC catalogue additions (packages/shared-types/src/rbac.ts)
INSERT INTO "permissions" ("key", "description") VALUES
  ('subscription.read', 'View the subscription, entitlements and usage'),
  ('tenant.sso.manage', 'Manage enterprise single sign-on'),
  ('tenant.scim.manage', 'Manage SCIM provisioning tokens'),
  ('tenant.security.manage', 'Manage authentication policies (MFA)'),
  ('service_account.manage', 'Manage service accounts and API keys')
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "role_permissions" ("role_key", "permission_key") VALUES
  ('tenant.owner', 'subscription.read'),
  ('tenant.owner', 'tenant.sso.manage'),
  ('tenant.owner', 'tenant.scim.manage'),
  ('tenant.owner', 'tenant.security.manage'),
  ('tenant.owner', 'service_account.manage'),
  ('tenant.admin', 'subscription.read'),
  ('tenant.admin', 'tenant.sso.manage'),
  ('tenant.admin', 'tenant.scim.manage'),
  ('tenant.admin', 'tenant.security.manage'),
  ('tenant.admin', 'service_account.manage')
ON CONFLICT DO NOTHING;
