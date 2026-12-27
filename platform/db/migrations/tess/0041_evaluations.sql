-- DAT-137. Private cases, immutable snapshots and durable barrier before provider.
SET LOCAL ROLE tess_owner;
CREATE TABLE tess.evaluations (
 tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
 evaluation_id fundacao.identifier NOT NULL, subject_id fundacao.identifier NOT NULL,
 definition jsonb NOT NULL, revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,workspace_id,evaluation_id)
);
CREATE TABLE tess.evaluation_runs (
 tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
 evaluation_run_id fundacao.identifier NOT NULL, evaluation_id fundacao.identifier NOT NULL,
 subject_id fundacao.identifier NOT NULL, suite_revision integer NOT NULL, definition jsonb NOT NULL,
 target jsonb NOT NULL, case_ids jsonb NOT NULL, fingerprint text NOT NULL,
 idempotency_key text NOT NULL, input_digest text NOT NULL, revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 state text NOT NULL CHECK(state IN ('pending','running','completed','cancelled')),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,workspace_id,evaluation_run_id),
 UNIQUE(tenant_id,workspace_id,subject_id,idempotency_key),
 FOREIGN KEY(tenant_id,workspace_id,evaluation_id) REFERENCES tess.evaluations
);
CREATE TABLE tess.evaluation_case_runs (
 tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
 evaluation_run_id fundacao.identifier NOT NULL, case_id fundacao.identifier NOT NULL,
 subject_id fundacao.identifier NOT NULL, state text NOT NULL CHECK(state IN ('pending','running','passed','failed','error','interrupted','cancelled')),
 body jsonb NOT NULL, deadline_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,workspace_id,evaluation_run_id,case_id),
 FOREIGN KEY(tenant_id,workspace_id,evaluation_run_id) REFERENCES tess.evaluation_runs
);
CREATE UNIQUE INDEX evaluation_one_running ON tess.evaluation_case_runs(tenant_id,workspace_id,evaluation_run_id) WHERE state='running';
CREATE INDEX evaluation_runs_suite ON tess.evaluation_runs(tenant_id,workspace_id,evaluation_id,subject_id,created_at DESC);
ALTER TABLE tess.evaluations ENABLE ROW LEVEL SECURITY; ALTER TABLE tess.evaluations FORCE ROW LEVEL SECURITY;
ALTER TABLE tess.evaluation_runs ENABLE ROW LEVEL SECURITY; ALTER TABLE tess.evaluation_runs FORCE ROW LEVEL SECURITY;
ALTER TABLE tess.evaluation_case_runs ENABLE ROW LEVEL SECURITY; ALTER TABLE tess.evaluation_case_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.evaluations TO tess_owner,datacube_app USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
CREATE POLICY tenant_isolation ON tess.evaluation_runs TO tess_owner,datacube_app USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
CREATE POLICY tenant_isolation ON tess.evaluation_case_runs TO tess_owner,datacube_app USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT,UPDATE ON tess.evaluations,tess.evaluation_runs,tess.evaluation_case_runs TO datacube_app;
CREATE FUNCTION tess.evaluation_snapshot_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF ROW(NEW.tenant_id,NEW.workspace_id,NEW.evaluation_run_id,NEW.evaluation_id,NEW.subject_id,NEW.suite_revision,NEW.definition,NEW.target,NEW.case_ids,NEW.fingerprint,NEW.idempotency_key,NEW.input_digest)
 IS DISTINCT FROM ROW(OLD.tenant_id,OLD.workspace_id,OLD.evaluation_run_id,OLD.evaluation_id,OLD.subject_id,OLD.suite_revision,OLD.definition,OLD.target,OLD.case_ids,OLD.fingerprint,OLD.idempotency_key,OLD.input_digest)
 THEN RAISE EXCEPTION 'evaluation snapshots are immutable'; END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER evaluation_snapshot_immutable BEFORE UPDATE ON tess.evaluation_runs FOR EACH ROW EXECUTE FUNCTION tess.evaluation_snapshot_immutable();
ALTER TABLE tess.agent_invocations ADD COLUMN evaluation_provenance jsonb;
GRANT UPDATE (evaluation_provenance) ON tess.agent_invocations TO datacube_app;
RESET ROLE;
