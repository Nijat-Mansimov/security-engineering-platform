-- AlterTable
ALTER TABLE "git_user_accounts" ADD COLUMN     "forgejo_token_id" INTEGER,
ADD COLUMN     "token_scopes_version" INTEGER NOT NULL DEFAULT 1;


-- ===========================================================================
-- Hand-written: repository transfer between tenants (ADR-0012)
-- ===========================================================================
-- A repository can move to another tenant only through an explicit,
-- transaction-local declaration made by the transfer code after authorization:
--   SELECT set_config('app.transfer_target_tenant_id', <target>, true)
-- The row must be visible in the current (source) tenant context, and the new
-- tenant_id must equal the declared target. The composite FK
-- (tenant_id, organization_id, owner_slug) -> organizations guarantees the
-- target organization belongs to the target tenant.
CREATE FUNCTION app_transfer_target_tenant_id() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT NULLIF(current_setting('app.transfer_target_tenant_id', true), '')::uuid $$;

CREATE POLICY "repositories_transfer" ON "repositories" FOR UPDATE
  USING ("tenant_id" = app_current_tenant_id())
  WITH CHECK (
    app_current_tenant_id() IS NOT NULL
    AND "tenant_id" = app_transfer_target_tenant_id()
  );
