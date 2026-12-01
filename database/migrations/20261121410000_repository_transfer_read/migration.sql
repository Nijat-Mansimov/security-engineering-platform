-- PostgreSQL checks the NEW row of an UPDATE against SELECT policies when the
-- statement reads the table (WHERE clause). A transferred repository row
-- belongs to the target tenant, so it must be readable within the transfer
-- transaction — and only there: the target is declared transaction-locally by
-- allowRepositoryTransferTo() after the actor was authorized on both tenants.
CREATE POLICY "repositories_transfer_read" ON "repositories" FOR SELECT
  USING (
    app_current_tenant_id() IS NOT NULL
    AND "tenant_id" = app_transfer_target_tenant_id()
  );
