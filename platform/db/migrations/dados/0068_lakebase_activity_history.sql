SET LOCAL ROLE dados_owner;

ALTER TABLE dados.lakebase_projects
  ADD COLUMN next_activity_sample_at timestamptz NOT NULL DEFAULT current_timestamp;
CREATE INDEX lakebase_activity_due ON dados.lakebase_projects (next_activity_sample_at, tenant_id)
  WHERE state = 'ready' AND compute_state = 'ACTIVE';
CREATE POLICY system_lakebase_activity_due ON dados.lakebase_projects FOR SELECT TO datacube_system
  USING (state = 'ready' AND compute_state = 'ACTIVE');
GRANT SELECT (tenant_id, next_activity_sample_at) ON dados.lakebase_projects TO datacube_system;

CREATE TABLE dados.lakebase_activity_samples (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  project_id uuid NOT NULL,
  observed_at timestamptz NOT NULL,
  total integer NOT NULL CHECK (total >= 0),
  active integer NOT NULL CHECK (active >= 0),
  idle integer NOT NULL CHECK (idle >= 0),
  idle_in_transaction integer NOT NULL CHECK (idle_in_transaction >= 0),
  unclassified integer NOT NULL CHECK (unclassified >= 0),
  database_limit integer CHECK (database_limit >= 0),
  CHECK (total::bigint = active::bigint + idle + idle_in_transaction + unclassified),
  PRIMARY KEY (tenant_id, workspace_id, project_id, observed_at),
  FOREIGN KEY (tenant_id, workspace_id, project_id)
    REFERENCES dados.lakebase_projects (tenant_id, workspace_id, project_id) ON DELETE CASCADE
);
CREATE INDEX lakebase_activity_expiry ON dados.lakebase_activity_samples (observed_at, tenant_id);
ALTER TABLE dados.lakebase_activity_samples ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.lakebase_activity_samples FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_lakebase_activity_read ON dados.lakebase_activity_samples FOR SELECT TO datacube_app
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
CREATE POLICY tenant_lakebase_activity_insert ON dados.lakebase_activity_samples FOR INSERT TO datacube_app
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
CREATE POLICY tenant_lakebase_activity_expiry ON dados.lakebase_activity_samples FOR DELETE TO datacube_app
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '') AND observed_at <= current_timestamp - interval '168 hours');
CREATE POLICY system_lakebase_activity_expiry ON dados.lakebase_activity_samples FOR SELECT TO datacube_system
  USING (observed_at <= current_timestamp - interval '168 hours');
GRANT SELECT, INSERT, DELETE ON dados.lakebase_activity_samples TO datacube_app;
GRANT SELECT (tenant_id, observed_at) ON dados.lakebase_activity_samples TO datacube_system;

CREATE FUNCTION dados.lakebase_activity_due_tenants(collect boolean) RETURNS TABLE (tenant_id text)
  LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog, dados AS $$
    SELECT p.tenant_id::text FROM dados.lakebase_projects p
     WHERE collect AND p.next_activity_sample_at <= current_timestamp
    UNION
    SELECT s.tenant_id::text FROM dados.lakebase_activity_samples s
     WHERE s.observed_at <= current_timestamp - interval '168 hours'
    ORDER BY 1
  $$;
REVOKE ALL ON FUNCTION dados.lakebase_activity_due_tenants(boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dados.lakebase_activity_due_tenants(boolean) TO datacube_system;
RESET ROLE;
