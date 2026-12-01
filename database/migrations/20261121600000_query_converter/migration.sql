-- CreateEnum
CREATE TYPE "conversion_mode" AS ENUM ('STRICT', 'ASSISTED', 'BEST_EFFORT');

-- CreateEnum
CREATE TYPE "conversion_status" AS ENUM ('QUEUED', 'RUNNING', 'SUCCEEDED', 'SUCCEEDED_WITH_WARNINGS', 'FAILED');

-- CreateTable
CREATE TABLE "conversions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_by_user_id" UUID,
    "source_dialect" VARCHAR(200) NOT NULL,
    "target_dialect" VARCHAR(200) NOT NULL,
    "mode" "conversion_mode" NOT NULL,
    "status" "conversion_status" NOT NULL DEFAULT 'QUEUED',
    "source_query" TEXT NOT NULL,
    "source_query_sha256" CHAR(64) NOT NULL,
    "repository_id" UUID,
    "rule_id" UUID,
    "rule_commit_sha" VARCHAR(64),
    "field_mapping_set_id" UUID,
    "options" JSONB NOT NULL DEFAULT '{}',
    "idempotency_key" VARCHAR(128),
    "request_hash" CHAR(64) NOT NULL,
    "error_code" VARCHAR(100),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMPTZ(3),
    "completed_at" TIMESTAMPTZ(3),

    CONSTRAINT "conversions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "conversion_results" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "conversion_id" UUID NOT NULL,
    "status" "conversion_status" NOT NULL,
    "method" VARCHAR(20) NOT NULL,
    "target_query" TEXT,
    "warnings" JSONB NOT NULL DEFAULT '[]',
    "unsupported" JSONB NOT NULL DEFAULT '[]',
    "field_mappings" JSONB NOT NULL DEFAULT '[]',
    "semantic_differences" JSONB NOT NULL DEFAULT '[]',
    "validation" JSONB NOT NULL DEFAULT '{}',
    "review_required" BOOLEAN NOT NULL,
    "error" JSONB,
    "logical_source" VARCHAR(64),
    "ai_provider" VARCHAR(32),
    "ai_model" VARCHAR(64),
    "engine_version" VARCHAR(32) NOT NULL,
    "profile_name" VARCHAR(64) NOT NULL,
    "profile_version" VARCHAR(32) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "conversion_results_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "field_mappings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "description" VARCHAR(500),
    "fields" JSONB NOT NULL DEFAULT '[]',
    "sources" JSONB NOT NULL DEFAULT '[]',
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "field_mappings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "conversions_tenant_id_organization_id_created_at_idx" ON "conversions"("tenant_id", "organization_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "conversions_tenant_id_id_key" ON "conversions"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "conversions_tenant_id_created_by_user_id_idempotency_key_key" ON "conversions"("tenant_id", "created_by_user_id", "idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "conversion_results_tenant_id_id_key" ON "conversion_results"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "conversion_results_tenant_id_conversion_id_key" ON "conversion_results"("tenant_id", "conversion_id");

-- CreateIndex
CREATE UNIQUE INDEX "field_mappings_tenant_id_id_key" ON "field_mappings"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "field_mappings_tenant_id_organization_id_name_key" ON "field_mappings"("tenant_id", "organization_id", "name");

-- AddForeignKey
ALTER TABLE "conversions" ADD CONSTRAINT "conversions_tenant_id_organization_id_fkey" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "organizations"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "conversion_results" ADD CONSTRAINT "conversion_results_tenant_id_conversion_id_fkey" FOREIGN KEY ("tenant_id", "conversion_id") REFERENCES "conversions"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "field_mappings" ADD CONSTRAINT "field_mappings_tenant_id_organization_id_fkey" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "organizations"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ===========================================================================
-- Hand-written section
-- ===========================================================================

-- Tenant-owned converter tables: tenant context only (reads and writes).
ALTER TABLE "conversions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "conversions" FORCE ROW LEVEL SECURITY;
CREATE POLICY "conversions_isolation" ON "conversions"
  USING ("tenant_id" = app_current_tenant_id())
  WITH CHECK ("tenant_id" = app_current_tenant_id());

ALTER TABLE "conversion_results" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "conversion_results" FORCE ROW LEVEL SECURITY;
CREATE POLICY "conversion_results_isolation" ON "conversion_results"
  USING ("tenant_id" = app_current_tenant_id())
  WITH CHECK ("tenant_id" = app_current_tenant_id());

ALTER TABLE "field_mappings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "field_mappings" FORCE ROW LEVEL SECURITY;
CREATE POLICY "field_mappings_isolation" ON "field_mappings"
  USING ("tenant_id" = app_current_tenant_id())
  WITH CHECK ("tenant_id" = app_current_tenant_id());

ALTER TABLE "conversions"
  ADD CONSTRAINT "conversions_dialect_format" CHECK (
    "source_dialect" ~ '^[a-z0-9][a-z0-9_-]{0,63}:[a-z0-9][a-z0-9_-]{0,63}(@[A-Za-z0-9][A-Za-z0-9._-]{0,31})?$'
    AND "target_dialect" ~ '^[a-z0-9][a-z0-9_-]{0,63}:[a-z0-9][a-z0-9_-]{0,63}(@[A-Za-z0-9][A-Za-z0-9._-]{0,31})?$'
  ),
  ADD CONSTRAINT "conversions_query_size" CHECK (length("source_query") BETWEEN 1 AND 65536),
  ADD CONSTRAINT "conversions_hashes_hex" CHECK (
    "source_query_sha256" ~ '^[0-9a-f]{64}$' AND "request_hash" ~ '^[0-9a-f]{64}$'
  ),
  ADD CONSTRAINT "conversions_idempotency_key_format" CHECK (
    "idempotency_key" IS NULL OR "idempotency_key" ~ '^[A-Za-z0-9._:-]{1,128}$'
  ),
  ADD CONSTRAINT "conversions_rule_provenance" CHECK (
    ("rule_id" IS NULL AND "repository_id" IS NULL) OR ("rule_id" IS NOT NULL AND "repository_id" IS NOT NULL)
  ),
  ADD CONSTRAINT "conversions_attempts_non_negative" CHECK ("attempts" >= 0);

ALTER TABLE "conversion_results"
  ADD CONSTRAINT "conversion_results_method" CHECK ("method" IN ('deterministic', 'ai_assisted', 'none')),
  ADD CONSTRAINT "conversion_results_final_status" CHECK ("status" IN ('SUCCEEDED', 'SUCCEEDED_WITH_WARNINGS', 'FAILED')),
  ADD CONSTRAINT "conversion_results_query_presence" CHECK (("status" = 'FAILED') = ("target_query" IS NULL)),
  ADD CONSTRAINT "conversion_results_ai_review" CHECK ("method" <> 'ai_assisted' OR "review_required");

ALTER TABLE "field_mappings"
  ADD CONSTRAINT "field_mappings_name_not_blank" CHECK (length(trim("name")) > 0),
  ADD CONSTRAINT "field_mappings_json_arrays" CHECK (
    jsonb_typeof("fields") = 'array' AND jsonb_typeof("sources") = 'array'
  ),
  ADD CONSTRAINT "field_mappings_version_positive" CHECK ("version" >= 1);

-- Conversion results are immutable for the runtime role.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sep_app') THEN
    REVOKE UPDATE ON TABLE "conversion_results" FROM sep_app;
  END IF;
END
$$;

-- RBAC catalogue additions (packages/shared-types/src/rbac.ts).
INSERT INTO "permissions" ("key", "description") VALUES
  ('conversion.read', 'View query conversions and field mappings'),
  ('conversion.create', 'Run query conversions'),
  ('field_mapping.manage', 'Manage converter field mappings')
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "role_permissions" ("role_key", "permission_key") VALUES
  ('tenant.owner', 'conversion.read'),
  ('tenant.owner', 'conversion.create'),
  ('tenant.owner', 'field_mapping.manage'),
  ('tenant.admin', 'conversion.read'),
  ('tenant.admin', 'conversion.create'),
  ('tenant.admin', 'field_mapping.manage'),
  ('organization.admin', 'conversion.read'),
  ('organization.admin', 'conversion.create'),
  ('organization.admin', 'field_mapping.manage'),
  ('organization.member', 'conversion.read'),
  ('organization.member', 'conversion.create')
ON CONFLICT DO NOTHING;
