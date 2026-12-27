-- DAT-320 and DAT-325: Individual access to the Datacube Database.
-- The project's owner role no longer has a password: owner_secret is no longer recorded (the column stays; in the old projects the reference comes out with the project).
-- Access scan needs to know which tenants have ready design, including with the suspended computer (a branch may be active). The system's reading policy
-- starts to cover every project ready, and the function of the connection sample, which depended on it to skip the suspended ones, filters for itself.
SET LOCAL ROLE dados_owner;

ALTER POLICY system_lakebase_activity_due ON dados.lakebase_projects USING (state = 'ready');
GRANT SELECT (state, compute_state) ON dados.lakebase_projects TO datacube_system;

CREATE OR REPLACE FUNCTION dados.lakebase_activity_due_tenants(collect boolean) RETURNS TABLE (tenant_id text)
  LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog, dados AS $$
    SELECT p.tenant_id::text FROM dados.lakebase_projects p
     WHERE collect AND p.state = 'ready' AND p.compute_state = 'ACTIVE' AND p.next_activity_sample_at <= current_timestamp
    UNION
    SELECT s.tenant_id::text FROM dados.lakebase_activity_samples s
     WHERE s.observed_at <= current_timestamp - interval '168 hours'
    ORDER BY 1
  $$;

CREATE FUNCTION dados.lakebase_access_tenants() RETURNS TABLE (tenant_id text)
  LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog, dados AS $$
    SELECT DISTINCT p.tenant_id::text FROM dados.lakebase_projects p WHERE p.state = 'ready' ORDER BY 1
  $$;
REVOKE ALL ON FUNCTION dados.lakebase_access_tenants() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dados.lakebase_access_tenants() TO datacube_system;

RESET ROLE;
