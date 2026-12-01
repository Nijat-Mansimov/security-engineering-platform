-- CreateEnum
CREATE TYPE "repository_index_status" AS ENUM ('NEVER', 'INDEXING', 'INDEXED', 'PARTIAL', 'FAILED');

-- CreateEnum
CREATE TYPE "rule_format" AS ENUM ('SEP_DETECTION_V1', 'SIGMA');

-- CreateEnum
CREATE TYPE "rule_severity" AS ENUM ('INFORMATIONAL', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL');

-- CreateEnum
CREATE TYPE "rule_status" AS ENUM ('EXPERIMENTAL', 'TEST', 'STABLE', 'DEPRECATED');

-- CreateEnum
CREATE TYPE "rule_validation_status" AS ENUM ('VALID', 'WARNING', 'INVALID');

-- CreateEnum
CREATE TYPE "rule_deployment_status" AS ENUM ('NOT_DEPLOYED', 'PENDING', 'DEPLOYED', 'FAILED');

-- CreateEnum
CREATE TYPE "rule_metadata_kind" AS ENUM ('TACTIC', 'TECHNIQUE', 'TELEMETRY', 'DATA_SOURCE', 'PLATFORM', 'TAG');

-- AlterTable
ALTER TABLE "repositories" ADD COLUMN     "index_report" JSONB,
ADD COLUMN     "index_status" "repository_index_status" NOT NULL DEFAULT 'NEVER',
ADD COLUMN     "indexed_at" TIMESTAMPTZ(3),
ADD COLUMN     "indexed_commit_sha" VARCHAR(64);

-- CreateTable
CREATE TABLE "mitre_tactics" (
    "id" VARCHAR(10) NOT NULL,
    "short_name" VARCHAR(64) NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "sort_order" INTEGER NOT NULL,

    CONSTRAINT "mitre_tactics_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mitre_techniques" (
    "id" VARCHAR(12) NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "parent_id" VARCHAR(12),
    "tactics" TEXT[],
    "platforms" TEXT[],

    CONSTRAINT "mitre_techniques_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reference_data_versions" (
    "name" VARCHAR(64) NOT NULL,
    "version" VARCHAR(32) NOT NULL,
    "source_sha256" CHAR(64) NOT NULL,
    "loaded_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reference_data_versions_pkey" PRIMARY KEY ("name")
);

-- CreateTable
CREATE TABLE "rules" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "repository_id" UUID NOT NULL,
    "rule_uid" VARCHAR(64) NOT NULL,
    "path" VARCHAR(1024) NOT NULL,
    "format" "rule_format" NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "description" TEXT,
    "author" VARCHAR(255),
    "severity" "rule_severity",
    "category" VARCHAR(100),
    "status" "rule_status",
    "query_language" VARCHAR(32) NOT NULL,
    "dialect" VARCHAR(200),
    "query_text" TEXT NOT NULL,
    "false_positives" JSONB NOT NULL DEFAULT '[]',
    "references" JSONB NOT NULL DEFAULT '[]',
    "validation_status" "rule_validation_status" NOT NULL,
    "validation_issues" JSONB NOT NULL DEFAULT '[]',
    "deployment_status" "rule_deployment_status" NOT NULL DEFAULT 'NOT_DEPLOYED',
    "current_commit_sha" VARCHAR(64),
    "blob_sha" VARCHAR(64) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rule_versions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "rule_id" UUID NOT NULL,
    "commit_sha" VARCHAR(64) NOT NULL,
    "blob_sha" VARCHAR(64) NOT NULL,
    "path" VARCHAR(1024) NOT NULL,
    "document" JSONB NOT NULL,
    "validation_status" "rule_validation_status" NOT NULL,
    "validation_issues" JSONB NOT NULL DEFAULT '[]',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rule_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rule_metadata" (
    "tenant_id" UUID NOT NULL,
    "rule_id" UUID NOT NULL,
    "kind" "rule_metadata_kind" NOT NULL,
    "value" VARCHAR(200) NOT NULL,

    CONSTRAINT "rule_metadata_pkey" PRIMARY KEY ("rule_id","kind","value")
);

-- CreateIndex
CREATE UNIQUE INDEX "mitre_tactics_short_name_key" ON "mitre_tactics"("short_name");

-- CreateIndex
CREATE INDEX "mitre_techniques_parent_id_idx" ON "mitre_techniques"("parent_id");

-- CreateIndex
CREATE INDEX "rules_tenant_id_repository_id_deleted_at_idx" ON "rules"("tenant_id", "repository_id", "deleted_at");

-- CreateIndex
CREATE UNIQUE INDEX "rules_tenant_id_id_key" ON "rules"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "rules_repository_id_rule_uid_key" ON "rules"("repository_id", "rule_uid");

-- CreateIndex
CREATE INDEX "rule_versions_tenant_id_rule_id_created_at_idx" ON "rule_versions"("tenant_id", "rule_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "rule_versions_rule_id_commit_sha_key" ON "rule_versions"("rule_id", "commit_sha");

-- CreateIndex
CREATE INDEX "rule_metadata_tenant_id_kind_value_idx" ON "rule_metadata"("tenant_id", "kind", "value");

-- AddForeignKey
ALTER TABLE "rules" ADD CONSTRAINT "rules_tenant_id_repository_id_fkey" FOREIGN KEY ("tenant_id", "repository_id") REFERENCES "repositories"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rule_versions" ADD CONSTRAINT "rule_versions_tenant_id_rule_id_fkey" FOREIGN KEY ("tenant_id", "rule_id") REFERENCES "rules"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rule_metadata" ADD CONSTRAINT "rule_metadata_tenant_id_rule_id_fkey" FOREIGN KEY ("tenant_id", "rule_id") REFERENCES "rules"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ===========================================================================
-- Hand-written section
-- ===========================================================================

-- Tenant-owned detection tables: tenant context only (reads and writes).
ALTER TABLE "rules" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "rules" FORCE ROW LEVEL SECURITY;
CREATE POLICY "rules_isolation" ON "rules"
  USING ("tenant_id" = app_current_tenant_id())
  WITH CHECK ("tenant_id" = app_current_tenant_id());

ALTER TABLE "rule_versions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "rule_versions" FORCE ROW LEVEL SECURITY;
CREATE POLICY "rule_versions_isolation" ON "rule_versions"
  USING ("tenant_id" = app_current_tenant_id())
  WITH CHECK ("tenant_id" = app_current_tenant_id());

ALTER TABLE "rule_metadata" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "rule_metadata" FORCE ROW LEVEL SECURITY;
CREATE POLICY "rule_metadata_isolation" ON "rule_metadata"
  USING ("tenant_id" = app_current_tenant_id())
  WITH CHECK ("tenant_id" = app_current_tenant_id());

ALTER TABLE "rule_metadata"
  ADD CONSTRAINT "rule_metadata_value_not_blank" CHECK (length(trim("value")) > 0);
ALTER TABLE "rules"
  ADD CONSTRAINT "rules_uid_format" CHECK ("rule_uid" ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$');

-- Rule versions are immutable history for the runtime role.
-- Reference data is maintained by the seed step (migration role) only.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sep_app') THEN
    REVOKE UPDATE ON TABLE "rule_versions" FROM sep_app;
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE "mitre_tactics", "mitre_techniques", "reference_data_versions" FROM sep_app;
  END IF;
END
$$;
