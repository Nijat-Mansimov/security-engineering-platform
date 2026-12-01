-- Profile contribution graph: workspaces a user belongs to. tenant_members is
-- tenant-scoped under RLS, so a viewer cannot list another user's memberships;
-- this function returns only tenant ids (no roles or other columns). The API
-- then evaluates, per tenant, which repositories the VIEWER may read and counts
-- the user's audited activity in those repositories only.
CREATE FUNCTION app_user_tenant_ids(p_user uuid)
  RETURNS TABLE (tenant_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$ SELECT m."tenant_id" FROM "tenant_members" m WHERE m."user_id" = p_user ORDER BY m."tenant_id" LIMIT 200 $$;

REVOKE ALL ON FUNCTION app_user_tenant_ids(uuid) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sep_app') THEN
    GRANT EXECUTE ON FUNCTION app_user_tenant_ids(uuid) TO sep_app;
  END IF;
END
$$;

-- Activity lookups by actor within a tenant.
CREATE INDEX "audit_logs_tenant_actor_created_idx" ON "audit_logs" ("tenant_id", "actor_user_id", "created_at");
