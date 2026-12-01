-- CreateEnum
CREATE TYPE "user_status" AS ENUM ('ACTIVE', 'DEACTIVATED');

-- CreateEnum
CREATE TYPE "tenant_kind" AS ENUM ('INDIVIDUAL', 'TEAM', 'ENTERPRISE');

-- CreateEnum
CREATE TYPE "tenant_status" AS ENUM ('ACTIVE', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "member_status" AS ENUM ('ACTIVE', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "role_scope" AS ENUM ('TENANT', 'ORGANIZATION', 'TEAM', 'REPOSITORY');

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "username" VARCHAR(39) NOT NULL,
    "email" VARCHAR(320),
    "email_verified" BOOLEAN NOT NULL DEFAULT false,
    "display_name" VARCHAR(200),
    "status" "user_status" NOT NULL DEFAULT 'ACTIVE',
    "deactivated_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "external_identities" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "issuer" VARCHAR(512) NOT NULL,
    "subject" VARCHAR(255) NOT NULL,
    "last_login_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "external_identities_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tenants" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "slug" VARCHAR(39) NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "kind" "tenant_kind" NOT NULL,
    "status" "tenant_status" NOT NULL DEFAULT 'ACTIVE',
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "tenants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "organizations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "slug" VARCHAR(39) NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "description" VARCHAR(500),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "organizations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tenant_members" (
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "status" "member_status" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "tenant_members_pkey" PRIMARY KEY ("tenant_id","user_id")
);

-- CreateTable
CREATE TABLE "teams" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "slug" VARCHAR(39) NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "description" VARCHAR(500),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "teams_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "team_members" (
    "tenant_id" UUID NOT NULL,
    "team_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "team_members_pkey" PRIMARY KEY ("tenant_id","team_id","user_id")
);

-- CreateTable
CREATE TABLE "permissions" (
    "key" VARCHAR(64) NOT NULL,
    "description" VARCHAR(255) NOT NULL,

    CONSTRAINT "permissions_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "roles" (
    "key" VARCHAR(64) NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "description" VARCHAR(255) NOT NULL,
    "scope" "role_scope" NOT NULL,
    "is_system" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "roles_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "role_permissions" (
    "role_key" VARCHAR(64) NOT NULL,
    "permission_key" VARCHAR(64) NOT NULL,

    CONSTRAINT "role_permissions_pkey" PRIMARY KEY ("role_key","permission_key")
);

-- CreateTable
CREATE TABLE "member_roles" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "role_key" VARCHAR(64) NOT NULL,
    "scope" "role_scope" NOT NULL,
    "user_id" UUID,
    "principal_team_id" UUID,
    "organization_id" UUID,
    "team_id" UUID,
    "principal_key" UUID NOT NULL,
    "scope_key" UUID NOT NULL,
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "member_roles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID,
    "actor_user_id" UUID,
    "action" VARCHAR(100) NOT NULL,
    "target_type" VARCHAR(50),
    "target_id" VARCHAR(100),
    "request_id" VARCHAR(128),
    "ip_address" VARCHAR(45),
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_username_key" ON "users"("username");

-- CreateIndex
CREATE INDEX "users_email_idx" ON "users"("email");

-- CreateIndex
CREATE INDEX "external_identities_user_id_idx" ON "external_identities"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "external_identities_issuer_subject_key" ON "external_identities"("issuer", "subject");

-- CreateIndex
CREATE UNIQUE INDEX "tenants_slug_key" ON "tenants"("slug");

-- CreateIndex
CREATE INDEX "tenants_created_by_user_id_idx" ON "tenants"("created_by_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "organizations_slug_key" ON "organizations"("slug");

-- CreateIndex
CREATE INDEX "organizations_tenant_id_idx" ON "organizations"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "organizations_tenant_id_id_key" ON "organizations"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "tenant_members_user_id_idx" ON "tenant_members"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "teams_tenant_id_id_key" ON "teams"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "teams_tenant_id_organization_id_slug_key" ON "teams"("tenant_id", "organization_id", "slug");

-- CreateIndex
CREATE INDEX "team_members_tenant_id_user_id_idx" ON "team_members"("tenant_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "roles_key_scope_key" ON "roles"("key", "scope");

-- CreateIndex
CREATE INDEX "member_roles_tenant_id_user_id_idx" ON "member_roles"("tenant_id", "user_id");

-- CreateIndex
CREATE INDEX "member_roles_tenant_id_principal_team_id_idx" ON "member_roles"("tenant_id", "principal_team_id");

-- CreateIndex
CREATE UNIQUE INDEX "member_roles_tenant_id_role_key_principal_key_scope_key_key" ON "member_roles"("tenant_id", "role_key", "principal_key", "scope_key");

-- CreateIndex
CREATE INDEX "audit_logs_tenant_id_created_at_id_idx" ON "audit_logs"("tenant_id", "created_at" DESC, "id");

-- AddForeignKey
ALTER TABLE "external_identities" ADD CONSTRAINT "external_identities_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_members" ADD CONSTRAINT "tenant_members_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_members" ADD CONSTRAINT "tenant_members_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "teams" ADD CONSTRAINT "teams_tenant_id_organization_id_fkey" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "organizations"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "team_members" ADD CONSTRAINT "team_members_tenant_id_team_id_fkey" FOREIGN KEY ("tenant_id", "team_id") REFERENCES "teams"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "team_members" ADD CONSTRAINT "team_members_tenant_id_user_id_fkey" FOREIGN KEY ("tenant_id", "user_id") REFERENCES "tenant_members"("tenant_id", "user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_role_key_fkey" FOREIGN KEY ("role_key") REFERENCES "roles"("key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_permission_key_fkey" FOREIGN KEY ("permission_key") REFERENCES "permissions"("key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "member_roles" ADD CONSTRAINT "member_roles_role_key_scope_fkey" FOREIGN KEY ("role_key", "scope") REFERENCES "roles"("key", "scope") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "member_roles" ADD CONSTRAINT "member_roles_tenant_id_user_id_fkey" FOREIGN KEY ("tenant_id", "user_id") REFERENCES "tenant_members"("tenant_id", "user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "member_roles" ADD CONSTRAINT "member_roles_tenant_id_principal_team_id_fkey" FOREIGN KEY ("tenant_id", "principal_team_id") REFERENCES "teams"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "member_roles" ADD CONSTRAINT "member_roles_tenant_id_organization_id_fkey" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "organizations"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "member_roles" ADD CONSTRAINT "member_roles_tenant_id_team_id_fkey" FOREIGN KEY ("tenant_id", "team_id") REFERENCES "teams"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ===========================================================================
-- Hand-written section (reviewed SQL — not generated by Prisma)
-- ===========================================================================

-- ---- Integrity constraints -------------------------------------------------

ALTER TABLE "users"
  ADD CONSTRAINT "users_username_format" CHECK ("username" ~ '^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$');
ALTER TABLE "tenants"
  ADD CONSTRAINT "tenants_slug_format" CHECK ("slug" ~ '^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$');
ALTER TABLE "organizations"
  ADD CONSTRAINT "organizations_slug_format" CHECK ("slug" ~ '^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$');
ALTER TABLE "teams"
  ADD CONSTRAINT "teams_slug_format" CHECK ("slug" ~ '^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$');

ALTER TABLE "member_roles"
  ADD CONSTRAINT "member_roles_single_principal"
    CHECK (("user_id" IS NULL) <> ("principal_team_id" IS NULL)),
  ADD CONSTRAINT "member_roles_principal_key"
    CHECK ("principal_key" = COALESCE("user_id", "principal_team_id")),
  ADD CONSTRAINT "member_roles_scope_target" CHECK (
    ("scope" = 'TENANT'       AND "organization_id" IS NULL     AND "team_id" IS NULL) OR
    ("scope" = 'ORGANIZATION' AND "organization_id" IS NOT NULL AND "team_id" IS NULL) OR
    ("scope" = 'TEAM'         AND "organization_id" IS NULL     AND "team_id" IS NOT NULL)
  ),
  ADD CONSTRAINT "member_roles_scope_key"
    CHECK ("scope_key" = COALESCE("team_id", "organization_id", "tenant_id"));

-- ---- Tenant context ----------------------------------------------------------
-- Set per transaction by withTenantContext() in @sep/database:
--   SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)
-- is_local=true scopes the values to the transaction, so they never leak to the
-- next user of a pooled connection.

CREATE FUNCTION app_current_tenant_id() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid $$;

CREATE FUNCTION app_current_user_id() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT NULLIF(current_setting('app.user_id', true), '')::uuid $$;

-- ---- Row Level Security --------------------------------------------------------
-- Rule: rows are visible only inside the matching tenant context. Without a
-- tenant context (user context only) a user may see the tenants,
-- organizations, memberships and role assignments they belong to — and
-- nothing else. Writes always require the matching tenant context.

ALTER TABLE "tenants" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tenants" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenants_isolation" ON "tenants"
  USING (
    "id" = app_current_tenant_id()
    OR (app_current_tenant_id() IS NULL
        AND "id" IN (SELECT tm."tenant_id" FROM "tenant_members" tm
                     WHERE tm."user_id" = app_current_user_id()))
  )
  WITH CHECK ("id" = app_current_tenant_id());

ALTER TABLE "organizations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "organizations" FORCE ROW LEVEL SECURITY;
CREATE POLICY "organizations_isolation" ON "organizations"
  USING (
    "tenant_id" = app_current_tenant_id()
    OR (app_current_tenant_id() IS NULL
        AND "tenant_id" IN (SELECT tm."tenant_id" FROM "tenant_members" tm
                            WHERE tm."user_id" = app_current_user_id()))
  )
  WITH CHECK ("tenant_id" = app_current_tenant_id());

ALTER TABLE "tenant_members" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tenant_members" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_members_isolation" ON "tenant_members"
  USING (
    "tenant_id" = app_current_tenant_id()
    OR (app_current_tenant_id() IS NULL AND "user_id" = app_current_user_id())
  )
  WITH CHECK ("tenant_id" = app_current_tenant_id());

ALTER TABLE "member_roles" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "member_roles" FORCE ROW LEVEL SECURITY;
CREATE POLICY "member_roles_isolation" ON "member_roles"
  USING (
    "tenant_id" = app_current_tenant_id()
    OR (app_current_tenant_id() IS NULL AND "user_id" = app_current_user_id())
  )
  WITH CHECK ("tenant_id" = app_current_tenant_id());

ALTER TABLE "teams" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "teams" FORCE ROW LEVEL SECURITY;
CREATE POLICY "teams_isolation" ON "teams"
  USING ("tenant_id" = app_current_tenant_id())
  WITH CHECK ("tenant_id" = app_current_tenant_id());

ALTER TABLE "team_members" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "team_members" FORCE ROW LEVEL SECURITY;
CREATE POLICY "team_members_isolation" ON "team_members"
  USING ("tenant_id" = app_current_tenant_id())
  WITH CHECK ("tenant_id" = app_current_tenant_id());

-- Audit records of a tenant are readable only in its context. Platform-level
-- events (tenant_id NULL) can be written but never read by the runtime role.
ALTER TABLE "audit_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "audit_logs" FORCE ROW LEVEL SECURITY;
CREATE POLICY "audit_logs_read" ON "audit_logs" FOR SELECT
  USING ("tenant_id" = app_current_tenant_id());
CREATE POLICY "audit_logs_insert" ON "audit_logs" FOR INSERT
  WITH CHECK ("tenant_id" IS NULL OR "tenant_id" = app_current_tenant_id());

-- ---- Runtime role privileges -------------------------------------------------
-- Guarded so the migration also applies to shadow databases.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sep_app') THEN
    -- Audit log is append-only.
    REVOKE UPDATE, DELETE, TRUNCATE ON TABLE "audit_logs" FROM sep_app;
    -- RBAC catalogue is managed exclusively by migrations.
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE "permissions", "roles", "role_permissions" FROM sep_app;
  END IF;
END
$$;

-- ---- RBAC catalogue seed (generated from packages/shared-types/src/rbac.ts) ----
INSERT INTO "permissions" ("key", "description") VALUES
  ('tenant.read', 'View the workspace'),
  ('tenant.settings.manage', 'Change workspace settings'),
  ('tenant.members.read', 'List workspace members'),
  ('tenant.members.manage', 'Add and remove workspace members'),
  ('tenant.billing.manage', 'Manage subscription and billing'),
  ('tenant.audit.read', 'Read the workspace audit log'),
  ('organization.read', 'View organizations'),
  ('organization.manage', 'Change organization settings'),
  ('team.read', 'View teams'),
  ('team.create', 'Create teams'),
  ('team.manage', 'Change and delete teams'),
  ('team.members.manage', 'Add and remove team members'),
  ('role.assign', 'Assign and revoke roles'),
  ('repository.read', 'Read repositories'),
  ('repository.write', 'Push to repositories'),
  ('repository.delete', 'Delete repositories'),
  ('repository.admin', 'Administer repositories'),
  ('pull_request.create', 'Open pull requests'),
  ('pull_request.approve', 'Approve pull requests'),
  ('rule.create', 'Create detection rules'),
  ('rule.publish', 'Publish detection rules'),
  ('rule.deploy', 'Deploy detection rules to target platforms'),
  ('integration.manage', 'Manage SIEM/XDR integrations');

INSERT INTO "roles" ("key", "name", "description", "scope", "is_system") VALUES
  ('tenant.owner', 'Owner', 'Full control of the workspace, including billing', 'TENANT', true),
  ('tenant.admin', 'Administrator', 'Full control of the workspace except billing', 'TENANT', true),
  ('tenant.member', 'Member', 'Basic read access to the workspace', 'TENANT', true),
  ('organization.admin', 'Organization administrator', 'Manages one organization, its teams, repositories and rules', 'ORGANIZATION', true),
  ('organization.member', 'Organization member', 'Contributes to one organization', 'ORGANIZATION', true),
  ('team.maintainer', 'Team maintainer', 'Manages one team and its membership', 'TEAM', true),
  ('team.member', 'Team member', 'Member of one team', 'TEAM', true);

INSERT INTO "role_permissions" ("role_key", "permission_key") VALUES
  ('tenant.owner', 'tenant.read'),
  ('tenant.owner', 'tenant.settings.manage'),
  ('tenant.owner', 'tenant.members.read'),
  ('tenant.owner', 'tenant.members.manage'),
  ('tenant.owner', 'tenant.billing.manage'),
  ('tenant.owner', 'tenant.audit.read'),
  ('tenant.owner', 'organization.read'),
  ('tenant.owner', 'organization.manage'),
  ('tenant.owner', 'team.read'),
  ('tenant.owner', 'team.create'),
  ('tenant.owner', 'team.manage'),
  ('tenant.owner', 'team.members.manage'),
  ('tenant.owner', 'role.assign'),
  ('tenant.owner', 'repository.read'),
  ('tenant.owner', 'repository.write'),
  ('tenant.owner', 'repository.delete'),
  ('tenant.owner', 'repository.admin'),
  ('tenant.owner', 'pull_request.create'),
  ('tenant.owner', 'pull_request.approve'),
  ('tenant.owner', 'rule.create'),
  ('tenant.owner', 'rule.publish'),
  ('tenant.owner', 'rule.deploy'),
  ('tenant.owner', 'integration.manage'),
  ('tenant.admin', 'tenant.read'),
  ('tenant.admin', 'tenant.settings.manage'),
  ('tenant.admin', 'tenant.members.read'),
  ('tenant.admin', 'tenant.members.manage'),
  ('tenant.admin', 'tenant.audit.read'),
  ('tenant.admin', 'organization.read'),
  ('tenant.admin', 'organization.manage'),
  ('tenant.admin', 'team.read'),
  ('tenant.admin', 'team.create'),
  ('tenant.admin', 'team.manage'),
  ('tenant.admin', 'team.members.manage'),
  ('tenant.admin', 'role.assign'),
  ('tenant.admin', 'repository.read'),
  ('tenant.admin', 'repository.write'),
  ('tenant.admin', 'repository.delete'),
  ('tenant.admin', 'repository.admin'),
  ('tenant.admin', 'pull_request.create'),
  ('tenant.admin', 'pull_request.approve'),
  ('tenant.admin', 'rule.create'),
  ('tenant.admin', 'rule.publish'),
  ('tenant.admin', 'rule.deploy'),
  ('tenant.admin', 'integration.manage'),
  ('tenant.member', 'tenant.read'),
  ('tenant.member', 'tenant.members.read'),
  ('tenant.member', 'organization.read'),
  ('tenant.member', 'team.read'),
  ('tenant.member', 'repository.read'),
  ('organization.admin', 'organization.read'),
  ('organization.admin', 'organization.manage'),
  ('organization.admin', 'team.read'),
  ('organization.admin', 'team.create'),
  ('organization.admin', 'team.manage'),
  ('organization.admin', 'team.members.manage'),
  ('organization.admin', 'role.assign'),
  ('organization.admin', 'repository.read'),
  ('organization.admin', 'repository.write'),
  ('organization.admin', 'repository.delete'),
  ('organization.admin', 'repository.admin'),
  ('organization.admin', 'pull_request.create'),
  ('organization.admin', 'pull_request.approve'),
  ('organization.admin', 'rule.create'),
  ('organization.admin', 'rule.publish'),
  ('organization.admin', 'rule.deploy'),
  ('organization.admin', 'integration.manage'),
  ('organization.member', 'organization.read'),
  ('organization.member', 'team.read'),
  ('organization.member', 'repository.read'),
  ('organization.member', 'pull_request.create'),
  ('organization.member', 'rule.create'),
  ('team.maintainer', 'team.read'),
  ('team.maintainer', 'team.manage'),
  ('team.maintainer', 'team.members.manage'),
  ('team.member', 'team.read');
