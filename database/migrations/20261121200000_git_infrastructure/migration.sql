-- CreateEnum
CREATE TYPE "git_instance_kind" AS ENUM ('SHARED', 'DEDICATED');

-- CreateEnum
CREATE TYPE "repository_visibility" AS ENUM ('PRIVATE', 'PUBLIC');

-- CreateEnum
CREATE TYPE "repository_status" AS ENUM ('ACTIVE', 'ARCHIVED');

-- AlterTable
ALTER TABLE "member_roles" ADD COLUMN     "repository_id" UUID;

-- AlterTable
ALTER TABLE "tenants" ADD COLUMN     "git_instance_id" UUID;

-- CreateTable
CREATE TABLE "git_instances" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" VARCHAR(64) NOT NULL,
    "kind" "git_instance_kind" NOT NULL,
    "base_url" VARCHAR(512) NOT NULL,
    "api_version" VARCHAR(64),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "git_instances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "git_organizations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "git_instance_id" UUID NOT NULL,
    "forgejo_org_id" INTEGER NOT NULL,
    "forgejo_name" VARCHAR(40) NOT NULL,
    "webhook_id" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "git_organizations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "git_user_accounts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "git_instance_id" UUID NOT NULL,
    "forgejo_user_id" INTEGER NOT NULL,
    "forgejo_username" VARCHAR(40) NOT NULL,
    "encrypted_access_token" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "git_user_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "repositories" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "owner_slug" VARCHAR(39) NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "name_key" VARCHAR(100) NOT NULL,
    "description" VARCHAR(500),
    "visibility" "repository_visibility" NOT NULL DEFAULT 'PRIVATE',
    "status" "repository_status" NOT NULL DEFAULT 'ACTIVE',
    "default_branch" VARCHAR(255) NOT NULL DEFAULT 'main',
    "forked_from_repository_id" UUID,
    "git_instance_id" UUID NOT NULL,
    "forgejo_repo_id" INTEGER NOT NULL,
    "forgejo_owner" VARCHAR(40) NOT NULL,
    "forgejo_name" VARCHAR(100) NOT NULL,
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "repositories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "git_access_tokens" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "token_hash" CHAR(64) NOT NULL,
    "display_prefix" VARCHAR(16) NOT NULL,
    "scopes" TEXT[],
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "last_used_at" TIMESTAMPTZ(3),
    "revoked_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "git_access_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_ssh_keys" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "title" VARCHAR(100) NOT NULL,
    "fingerprint" VARCHAR(100) NOT NULL,
    "public_key" TEXT NOT NULL,
    "git_instance_id" UUID NOT NULL,
    "forgejo_key_id" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_ssh_keys_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "git_instances_name_key" ON "git_instances"("name");

-- CreateIndex
CREATE UNIQUE INDEX "git_organizations_tenant_id_organization_id_git_instance_id_key" ON "git_organizations"("tenant_id", "organization_id", "git_instance_id");

-- CreateIndex
CREATE UNIQUE INDEX "git_organizations_git_instance_id_forgejo_name_key" ON "git_organizations"("git_instance_id", "forgejo_name");

-- CreateIndex
CREATE UNIQUE INDEX "git_user_accounts_user_id_git_instance_id_key" ON "git_user_accounts"("user_id", "git_instance_id");

-- CreateIndex
CREATE UNIQUE INDEX "git_user_accounts_git_instance_id_forgejo_username_key" ON "git_user_accounts"("git_instance_id", "forgejo_username");

-- CreateIndex
CREATE INDEX "repositories_tenant_id_organization_id_idx" ON "repositories"("tenant_id", "organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "repositories_tenant_id_id_key" ON "repositories"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "repositories_owner_slug_name_key_key" ON "repositories"("owner_slug", "name_key");

-- CreateIndex
CREATE UNIQUE INDEX "repositories_git_instance_id_forgejo_repo_id_key" ON "repositories"("git_instance_id", "forgejo_repo_id");

-- CreateIndex
CREATE UNIQUE INDEX "git_access_tokens_token_hash_key" ON "git_access_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "git_access_tokens_user_id_idx" ON "git_access_tokens"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "user_ssh_keys_fingerprint_key" ON "user_ssh_keys"("fingerprint");

-- CreateIndex
CREATE INDEX "user_ssh_keys_user_id_idx" ON "user_ssh_keys"("user_id");

-- CreateIndex
CREATE INDEX "member_roles_tenant_id_repository_id_idx" ON "member_roles"("tenant_id", "repository_id");

-- CreateIndex
CREATE UNIQUE INDEX "organizations_tenant_id_id_slug_key" ON "organizations"("tenant_id", "id", "slug");

-- AddForeignKey
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_git_instance_id_fkey" FOREIGN KEY ("git_instance_id") REFERENCES "git_instances"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "member_roles" ADD CONSTRAINT "member_roles_tenant_id_repository_id_fkey" FOREIGN KEY ("tenant_id", "repository_id") REFERENCES "repositories"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "git_organizations" ADD CONSTRAINT "git_organizations_tenant_id_organization_id_fkey" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "organizations"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "git_organizations" ADD CONSTRAINT "git_organizations_git_instance_id_fkey" FOREIGN KEY ("git_instance_id") REFERENCES "git_instances"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "git_user_accounts" ADD CONSTRAINT "git_user_accounts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "git_user_accounts" ADD CONSTRAINT "git_user_accounts_git_instance_id_fkey" FOREIGN KEY ("git_instance_id") REFERENCES "git_instances"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "repositories" ADD CONSTRAINT "repositories_tenant_id_organization_id_owner_slug_fkey" FOREIGN KEY ("tenant_id", "organization_id", "owner_slug") REFERENCES "organizations"("tenant_id", "id", "slug") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "repositories" ADD CONSTRAINT "repositories_git_instance_id_fkey" FOREIGN KEY ("git_instance_id") REFERENCES "git_instances"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "repositories" ADD CONSTRAINT "repositories_forked_from_repository_id_fkey" FOREIGN KEY ("forked_from_repository_id") REFERENCES "repositories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "git_access_tokens" ADD CONSTRAINT "git_access_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_ssh_keys" ADD CONSTRAINT "user_ssh_keys_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_ssh_keys" ADD CONSTRAINT "user_ssh_keys_git_instance_id_fkey" FOREIGN KEY ("git_instance_id") REFERENCES "git_instances"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ===========================================================================
-- Hand-written section (reviewed SQL — not generated by Prisma)
-- ===========================================================================

-- ---- Integrity -------------------------------------------------------------

ALTER TABLE "repositories"
  ADD CONSTRAINT "repositories_name_format" CHECK (
    "name" ~ '^[A-Za-z0-9._-]{1,100}$' AND "name" !~* '\.git$' AND "name" NOT IN ('.', '..')
  ),
  ADD CONSTRAINT "repositories_name_key" CHECK ("name_key" = lower("name"));

ALTER TABLE "git_access_tokens"
  ADD CONSTRAINT "git_access_tokens_scopes" CHECK (
    cardinality("scopes") > 0 AND "scopes" <@ ARRAY['git:read', 'git:write']::text[]
  );

-- Repository scope for role assignments.
ALTER TABLE "member_roles" DROP CONSTRAINT "member_roles_scope_target";
ALTER TABLE "member_roles" DROP CONSTRAINT "member_roles_scope_key";
ALTER TABLE "member_roles"
  ADD CONSTRAINT "member_roles_scope_target" CHECK (
    ("scope" = 'TENANT'       AND "organization_id" IS NULL     AND "team_id" IS NULL     AND "repository_id" IS NULL) OR
    ("scope" = 'ORGANIZATION' AND "organization_id" IS NOT NULL AND "team_id" IS NULL     AND "repository_id" IS NULL) OR
    ("scope" = 'TEAM'         AND "organization_id" IS NULL     AND "team_id" IS NOT NULL AND "repository_id" IS NULL) OR
    ("scope" = 'REPOSITORY'   AND "organization_id" IS NULL     AND "team_id" IS NULL     AND "repository_id" IS NOT NULL)
  ),
  ADD CONSTRAINT "member_roles_scope_key"
    CHECK ("scope_key" = COALESCE("repository_id", "team_id", "organization_id", "tenant_id"));

-- ---- Row Level Security --------------------------------------------------------

ALTER TABLE "git_organizations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "git_organizations" FORCE ROW LEVEL SECURITY;
CREATE POLICY "git_organizations_isolation" ON "git_organizations"
  USING ("tenant_id" = app_current_tenant_id())
  WITH CHECK ("tenant_id" = app_current_tenant_id());

-- Repositories: tenant context sees its own; without a tenant context (git
-- gateway routing, "find by path") a user sees repositories of their tenants
-- and anyone sees PUBLIC repositories. Writes require the tenant context.
ALTER TABLE "repositories" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "repositories" FORCE ROW LEVEL SECURITY;
CREATE POLICY "repositories_isolation" ON "repositories"
  USING (
    "tenant_id" = app_current_tenant_id()
    OR (app_current_tenant_id() IS NULL
        AND ("visibility" = 'PUBLIC'
             OR "tenant_id" IN (SELECT tm."tenant_id" FROM "tenant_members" tm
                                WHERE tm."user_id" = app_current_user_id()
                                  AND tm."status" = 'ACTIVE')))
  )
  WITH CHECK ("tenant_id" = app_current_tenant_id());

-- ---- RBAC catalogue (idempotent; generated from packages/shared-types/src/rbac.ts) ----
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
  ('repository.create', 'Create repositories'),
  ('repository.read', 'Read repositories'),
  ('repository.write', 'Push to repositories'),
  ('repository.delete', 'Delete repositories'),
  ('repository.admin', 'Administer repositories'),
  ('pull_request.create', 'Open pull requests'),
  ('pull_request.approve', 'Approve pull requests'),
  ('rule.create', 'Create detection rules'),
  ('rule.publish', 'Publish detection rules'),
  ('rule.deploy', 'Deploy detection rules to target platforms'),
  ('integration.manage', 'Manage SIEM/XDR integrations')
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "roles" ("key", "name", "description", "scope", "is_system") VALUES
  ('tenant.owner', 'Owner', 'Full control of the workspace, including billing', 'TENANT', true),
  ('tenant.admin', 'Administrator', 'Full control of the workspace except billing', 'TENANT', true),
  ('tenant.member', 'Member', 'Basic read access to the workspace', 'TENANT', true),
  ('organization.admin', 'Organization administrator', 'Manages one organization, its teams, repositories and rules', 'ORGANIZATION', true),
  ('organization.member', 'Organization member', 'Contributes to one organization', 'ORGANIZATION', true),
  ('team.maintainer', 'Team maintainer', 'Manages one team and its membership', 'TEAM', true),
  ('team.member', 'Team member', 'Member of one team', 'TEAM', true),
  ('repository.admin', 'Repository administrator', 'Full control of one repository', 'REPOSITORY', true),
  ('repository.write', 'Repository writer', 'Push, review and merge in one repository', 'REPOSITORY', true),
  ('repository.read', 'Repository reader', 'Read one repository and open pull requests from forks', 'REPOSITORY', true)
ON CONFLICT ("key") DO NOTHING;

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
  ('tenant.owner', 'repository.create'),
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
  ('tenant.admin', 'repository.create'),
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
  ('organization.admin', 'repository.create'),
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
  ('organization.member', 'repository.create'),
  ('organization.member', 'repository.read'),
  ('organization.member', 'pull_request.create'),
  ('organization.member', 'rule.create'),
  ('team.maintainer', 'team.read'),
  ('team.maintainer', 'team.manage'),
  ('team.maintainer', 'team.members.manage'),
  ('team.member', 'team.read'),
  ('repository.admin', 'repository.read'),
  ('repository.admin', 'repository.write'),
  ('repository.admin', 'repository.delete'),
  ('repository.admin', 'repository.admin'),
  ('repository.admin', 'pull_request.create'),
  ('repository.admin', 'pull_request.approve'),
  ('repository.admin', 'rule.create'),
  ('repository.admin', 'rule.publish'),
  ('repository.admin', 'rule.deploy'),
  ('repository.write', 'repository.read'),
  ('repository.write', 'repository.write'),
  ('repository.write', 'pull_request.create'),
  ('repository.write', 'pull_request.approve'),
  ('repository.write', 'rule.create'),
  ('repository.read', 'repository.read'),
  ('repository.read', 'pull_request.create')
ON CONFLICT DO NOTHING;
