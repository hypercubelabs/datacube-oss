-- DAT-134. Logic is private to the creator: changeable draft by CAS, immutable
-- publication and durable receipt before any external cost.
SET LOCAL ROLE tess_owner;
CREATE TABLE tess.logic_functions (
 tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
 logic_function_id fundacao.identifier NOT NULL, subject_id fundacao.identifier NOT NULL,
 definition jsonb NOT NULL, revision integer NOT NULL DEFAULT 1,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY (tenant_id,workspace_id,logic_function_id)
);
CREATE TABLE tess.logic_versions (
 tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
 logic_function_id fundacao.identifier NOT NULL, version integer NOT NULL,
 subject_id fundacao.identifier NOT NULL, definition jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY (tenant_id,workspace_id,logic_function_id,version),
 FOREIGN KEY (tenant_id,workspace_id,logic_function_id) REFERENCES tess.logic_functions ON DELETE CASCADE
);
CREATE TABLE tess.logic_runs (
 tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
 logic_run_id fundacao.identifier NOT NULL, logic_function_id fundacao.identifier NOT NULL,
 subject_id fundacao.identifier NOT NULL, version integer NOT NULL, idempotency_key text NOT NULL, input_digest text NOT NULL,
 state text NOT NULL CHECK(state IN ('running','succeeded','failed','interrupted')), body jsonb,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY (tenant_id,workspace_id,logic_run_id), UNIQUE(tenant_id,workspace_id,subject_id,idempotency_key),
 FOREIGN KEY (tenant_id,workspace_id,logic_function_id) REFERENCES tess.logic_functions
);
CREATE INDEX logic_runs_function ON tess.logic_runs(tenant_id,workspace_id,logic_function_id,subject_id,created_at DESC);
ALTER TABLE tess.logic_functions ENABLE ROW LEVEL SECURITY; ALTER TABLE tess.logic_functions FORCE ROW LEVEL SECURITY;
ALTER TABLE tess.logic_versions ENABLE ROW LEVEL SECURITY; ALTER TABLE tess.logic_versions FORCE ROW LEVEL SECURITY;
ALTER TABLE tess.logic_runs ENABLE ROW LEVEL SECURITY; ALTER TABLE tess.logic_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.logic_functions TO tess_owner,datacube_app USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
CREATE POLICY tenant_isolation ON tess.logic_versions TO tess_owner,datacube_app USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
CREATE POLICY tenant_isolation ON tess.logic_runs TO tess_owner,datacube_app USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT,UPDATE ON tess.logic_functions,tess.logic_runs TO datacube_app;
GRANT SELECT,INSERT ON tess.logic_versions TO datacube_app;
CREATE FUNCTION tess.logic_version_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'logic versions are immutable'; END;
$$;
CREATE TRIGGER logic_version_immutable BEFORE UPDATE OR DELETE ON tess.logic_versions
FOR EACH ROW EXECUTE FUNCTION tess.logic_version_immutable();
RESET ROLE;
