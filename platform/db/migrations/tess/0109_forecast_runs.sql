CREATE TABLE tess.forecast_runs (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  forecast_id fundacao.identifier NOT NULL,
  owner_id fundacao.identifier NOT NULL,
  run_id fundacao.identifier NOT NULL,
  experiment_id fundacao.identifier NOT NULL,
  tracking_run_id fundacao.identifier NOT NULL,
  dataset_id fundacao.identifier NOT NULL,
  definition_digest text NOT NULL,
  governance_digest text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  horizon integer NOT NULL CHECK (horizon BETWEEN 1 AND 365),
  result jsonb,
  attempt_id fundacao.identifier,
  PRIMARY KEY (tenant_id,workspace_id,forecast_id),
  UNIQUE (tenant_id,workspace_id,run_id)
);
CREATE INDEX forecast_runs_owner ON tess.forecast_runs (tenant_id,workspace_id,owner_id,created_at DESC,forecast_id);
ALTER TABLE tess.forecast_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.forecast_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.forecast_runs
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE ON tess.forecast_runs TO datacube_app;
