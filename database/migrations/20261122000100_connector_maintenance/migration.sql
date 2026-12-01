-- Connector maintenance across tenants (ADR-0016).
--
-- The worker's connector monitor must find stale connectors and expired job
-- leases in every tenant, but the runtime role only sees one tenant at a time
-- (RLS). Instead of a broad bypass, two SECURITY DEFINER functions return only
-- (tenant_id, id) pairs that need attention; the worker then processes each
-- row inside that tenant's normal RLS context. SELECT-only policies grant the
-- function owner (the migration role, never the runtime role) read access.

CREATE POLICY "connectors_maintenance_read" ON "connectors"
  FOR SELECT TO CURRENT_USER
  USING (true);

CREATE POLICY "connector_jobs_maintenance_read" ON "connector_jobs"
  FOR SELECT TO CURRENT_USER
  USING (true);

CREATE FUNCTION app_stale_connectors(stale_seconds integer)
  RETURNS TABLE (tenant_id uuid, connector_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT c."tenant_id", c."id"
      FROM "connectors" c
     WHERE c."status" = 'ACTIVE'
       AND c."health" IN ('ONLINE', 'DEGRADED')
       AND (c."last_seen_at" IS NULL
            OR c."last_seen_at" < now() - make_interval(secs => GREATEST(stale_seconds, 30)))
     ORDER BY c."last_seen_at" NULLS FIRST
     LIMIT 1000
  $$;

CREATE FUNCTION app_expired_connector_job_leases()
  RETURNS TABLE (tenant_id uuid, job_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT j."tenant_id", j."id"
      FROM "connector_jobs" j
     WHERE j."status" = 'LEASED'
       AND j."lease_expires_at" < now()
     ORDER BY j."lease_expires_at"
     LIMIT 1000
  $$;

REVOKE ALL ON FUNCTION app_stale_connectors(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_expired_connector_job_leases() FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sep_app') THEN
    GRANT EXECUTE ON FUNCTION app_stale_connectors(integer) TO sep_app;
    GRANT EXECUTE ON FUNCTION app_expired_connector_job_leases() TO sep_app;
  END IF;
END
$$;
