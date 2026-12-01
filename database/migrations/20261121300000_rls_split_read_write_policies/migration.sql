-- Security fix (found by tests/isolation): the widened visibility rules
-- (user-only context, PUBLIC repositories) were attached to policies without a
-- command restriction, so they also applied to UPDATE and DELETE. UPDATE was
-- still blocked by WITH CHECK, but DELETE has no WITH CHECK: a query without a
-- tenant context could have deleted rows it was only meant to read.
--
-- New shape per table:
--   <table>_read   FOR SELECT  — tenant context, or the widened read rules
--   <table>_insert FOR INSERT  — tenant context only
--   <table>_update FOR UPDATE  — tenant context only (USING and WITH CHECK)
--   <table>_delete FOR DELETE  — tenant context only

-- tenants
DROP POLICY "tenants_isolation" ON "tenants";
CREATE POLICY "tenants_read" ON "tenants" FOR SELECT
  USING (
    "id" = app_current_tenant_id()
    OR (app_current_tenant_id() IS NULL
        AND "id" IN (SELECT tm."tenant_id" FROM "tenant_members" tm
                     WHERE tm."user_id" = app_current_user_id()))
  );
CREATE POLICY "tenants_insert" ON "tenants" FOR INSERT WITH CHECK ("id" = app_current_tenant_id());
CREATE POLICY "tenants_update" ON "tenants" FOR UPDATE USING ("id" = app_current_tenant_id()) WITH CHECK ("id" = app_current_tenant_id());
CREATE POLICY "tenants_delete" ON "tenants" FOR DELETE USING ("id" = app_current_tenant_id());

-- organizations
DROP POLICY "organizations_isolation" ON "organizations";
CREATE POLICY "organizations_read" ON "organizations" FOR SELECT
  USING (
    "tenant_id" = app_current_tenant_id()
    OR (app_current_tenant_id() IS NULL
        AND "tenant_id" IN (SELECT tm."tenant_id" FROM "tenant_members" tm
                            WHERE tm."user_id" = app_current_user_id()))
  );
CREATE POLICY "organizations_insert" ON "organizations" FOR INSERT WITH CHECK ("tenant_id" = app_current_tenant_id());
CREATE POLICY "organizations_update" ON "organizations" FOR UPDATE USING ("tenant_id" = app_current_tenant_id()) WITH CHECK ("tenant_id" = app_current_tenant_id());
CREATE POLICY "organizations_delete" ON "organizations" FOR DELETE USING ("tenant_id" = app_current_tenant_id());

-- tenant_members
DROP POLICY "tenant_members_isolation" ON "tenant_members";
CREATE POLICY "tenant_members_read" ON "tenant_members" FOR SELECT
  USING (
    "tenant_id" = app_current_tenant_id()
    OR (app_current_tenant_id() IS NULL AND "user_id" = app_current_user_id())
  );
CREATE POLICY "tenant_members_insert" ON "tenant_members" FOR INSERT WITH CHECK ("tenant_id" = app_current_tenant_id());
CREATE POLICY "tenant_members_update" ON "tenant_members" FOR UPDATE USING ("tenant_id" = app_current_tenant_id()) WITH CHECK ("tenant_id" = app_current_tenant_id());
CREATE POLICY "tenant_members_delete" ON "tenant_members" FOR DELETE USING ("tenant_id" = app_current_tenant_id());

-- member_roles
DROP POLICY "member_roles_isolation" ON "member_roles";
CREATE POLICY "member_roles_read" ON "member_roles" FOR SELECT
  USING (
    "tenant_id" = app_current_tenant_id()
    OR (app_current_tenant_id() IS NULL AND "user_id" = app_current_user_id())
  );
CREATE POLICY "member_roles_insert" ON "member_roles" FOR INSERT WITH CHECK ("tenant_id" = app_current_tenant_id());
CREATE POLICY "member_roles_update" ON "member_roles" FOR UPDATE USING ("tenant_id" = app_current_tenant_id()) WITH CHECK ("tenant_id" = app_current_tenant_id());
CREATE POLICY "member_roles_delete" ON "member_roles" FOR DELETE USING ("tenant_id" = app_current_tenant_id());

-- repositories
DROP POLICY "repositories_isolation" ON "repositories";
CREATE POLICY "repositories_read" ON "repositories" FOR SELECT
  USING (
    "tenant_id" = app_current_tenant_id()
    OR (app_current_tenant_id() IS NULL
        AND ("visibility" = 'PUBLIC'
             OR "tenant_id" IN (SELECT tm."tenant_id" FROM "tenant_members" tm
                                WHERE tm."user_id" = app_current_user_id()
                                  AND tm."status" = 'ACTIVE')))
  );
CREATE POLICY "repositories_insert" ON "repositories" FOR INSERT WITH CHECK ("tenant_id" = app_current_tenant_id());
CREATE POLICY "repositories_update" ON "repositories" FOR UPDATE USING ("tenant_id" = app_current_tenant_id()) WITH CHECK ("tenant_id" = app_current_tenant_id());
CREATE POLICY "repositories_delete" ON "repositories" FOR DELETE USING ("tenant_id" = app_current_tenant_id());
