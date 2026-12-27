-- DAT-248 (MLX-02): execution traces of documental agents in the same structure as model dashes (0112).
-- Only metadata and times: the input text is never saved. 30-day retention with purge by the scheduler.
SET LOCAL ROLE tess_owner;
CREATE TABLE tess.document_agent_traces (
 tenant_id fundacao.identifier NOT NULL,
 workspace_id fundacao.identifier NOT NULL,
 agent_id fundacao.identifier NOT NULL,
 version_no integer NOT NULL,
 trace_id fundacao.identifier NOT NULL,
 subject_id fundacao.identifier NOT NULL,
 started_at timestamptz NOT NULL,
 trace jsonb NOT NULL CHECK (jsonb_typeof(trace)='object'),
 PRIMARY KEY (tenant_id,workspace_id,agent_id,version_no,trace_id),
 FOREIGN KEY (tenant_id,workspace_id,agent_id,version_no)
  REFERENCES tess.document_agent_versions (tenant_id,workspace_id,agent_id,version_no)
);
CREATE INDEX document_agent_traces_recent ON tess.document_agent_traces(tenant_id,workspace_id,started_at DESC,trace_id DESC);
CREATE INDEX document_agent_traces_agent ON tess.document_agent_traces(tenant_id,workspace_id,agent_id,started_at DESC,trace_id DESC);
CREATE INDEX document_agent_traces_expiry ON tess.document_agent_traces(started_at,tenant_id);
ALTER TABLE tess.document_agent_traces ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.document_agent_traces FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_read ON tess.document_agent_traces FOR SELECT TO datacube_app
 USING (tenant_id=nullif(current_setting('app.tenant_id',true),''));
CREATE POLICY tenant_insert ON tess.document_agent_traces FOR INSERT TO datacube_app
 WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),''));
-- Repeated request in flight record a dash 'unfinished' first; the request ending the complete.
CREATE POLICY tenant_update ON tess.document_agent_traces FOR UPDATE TO datacube_app
 USING (tenant_id=nullif(current_setting('app.tenant_id',true),'') AND trace->>'status'='unfinished')
 WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),''));
CREATE POLICY tenant_expire ON tess.document_agent_traces FOR DELETE TO datacube_app
 USING (tenant_id=nullif(current_setting('app.tenant_id',true),'') AND started_at<=current_timestamp-interval '30 days');
CREATE POLICY system_expiry_scan ON tess.document_agent_traces FOR SELECT TO datacube_system
 USING (started_at<=current_timestamp-interval '30 days');
GRANT SELECT,INSERT,DELETE ON tess.document_agent_traces TO datacube_app;
GRANT UPDATE (started_at,trace) ON tess.document_agent_traces TO datacube_app;
GRANT SELECT (tenant_id,started_at) ON tess.document_agent_traces TO datacube_system;
CREATE FUNCTION tess.expired_document_agent_trace_tenants(at_time timestamptz) RETURNS TABLE(tenant_id text)
 LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,tess AS $$
  SELECT DISTINCT t.tenant_id::text FROM tess.document_agent_traces t WHERE t.started_at<=at_time-interval '30 days'
 $$;
REVOKE ALL ON FUNCTION tess.expired_document_agent_trace_tenants(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tess.expired_document_agent_trace_tenants(timestamptz) TO datacube_system;
RESET ROLE;
