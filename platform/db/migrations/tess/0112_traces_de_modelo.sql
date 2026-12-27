SET LOCAL ROLE tess_owner;
CREATE TABLE tess.model_traces (
 tenant_id fundacao.identifier NOT NULL,
 workspace_id fundacao.identifier NOT NULL,
 model_id fundacao.identifier NOT NULL,
 version_no integer NOT NULL,
 trace_id fundacao.identifier NOT NULL,
 subject_id fundacao.identifier NOT NULL,
 started_at timestamptz NOT NULL,
 trace jsonb NOT NULL CHECK (jsonb_typeof(trace)='object'),
 PRIMARY KEY (tenant_id,workspace_id,model_id,version_no,trace_id),
 FOREIGN KEY (tenant_id,workspace_id,model_id,version_no)
  REFERENCES tess.registered_model_versions (tenant_id,workspace_id,model_id,version_no)
);
CREATE INDEX model_traces_recent ON tess.model_traces(tenant_id,workspace_id,model_id,version_no,started_at DESC,trace_id DESC);
CREATE INDEX model_traces_expiry ON tess.model_traces(started_at,tenant_id);
CREATE INDEX model_traces_subject ON tess.model_traces(tenant_id,workspace_id,model_id,version_no,subject_id,started_at DESC,trace_id DESC);
ALTER TABLE tess.model_traces ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.model_traces FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_read ON tess.model_traces FOR SELECT TO datacube_app
 USING (tenant_id=nullif(current_setting('app.tenant_id',true),''));
CREATE POLICY tenant_insert ON tess.model_traces FOR INSERT TO datacube_app
 WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),''));
CREATE POLICY tenant_expire ON tess.model_traces FOR DELETE TO datacube_app
 USING (tenant_id=nullif(current_setting('app.tenant_id',true),'') AND started_at<=current_timestamp-interval '30 days');
CREATE POLICY system_expiry_scan ON tess.model_traces FOR SELECT TO datacube_system
 USING (started_at<=current_timestamp-interval '30 days');
GRANT SELECT,INSERT,DELETE ON tess.model_traces TO datacube_app;
GRANT SELECT (tenant_id,started_at) ON tess.model_traces TO datacube_system;
CREATE FUNCTION tess.expired_model_trace_tenants(at_time timestamptz) RETURNS TABLE(tenant_id text)
 LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,tess AS $$
  SELECT DISTINCT t.tenant_id::text FROM tess.model_traces t WHERE t.started_at<=at_time-interval '30 days'
 $$;
REVOKE ALL ON FUNCTION tess.expired_model_trace_tenants(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tess.expired_model_trace_tenants(timestamptz) TO datacube_system;
RESET ROLE;
