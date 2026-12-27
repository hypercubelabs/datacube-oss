-- DAT-275 (R2A, SQL-24): Query profile per operator, as the engine (DuckDB) measured it in the execution of the query.
-- Recorded in the same transaction as the run turns succeeded, a line per run, after being awarded against the QueryProfile contract.
-- Only INSERT and SELECT: the profile of an execution does not change afterwards. The one who reads is the route of the Query History, and only for those who asked for the run.
SET LOCAL ROLE fundacao_owner;
CREATE TABLE fundacao.run_profiles (
  tenant_id    fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  run_id       fundacao.identifier NOT NULL,
  attempt_id   fundacao.identifier NOT NULL,
  profile      jsonb NOT NULL CHECK (jsonb_typeof(profile) = 'object' AND jsonb_typeof(profile -> 'operators') = 'array'),
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, run_id),
  FOREIGN KEY (tenant_id, workspace_id, run_id, attempt_id) REFERENCES fundacao.run_attempts (tenant_id, workspace_id, run_id, attempt_id) ON DELETE CASCADE
);
ALTER TABLE fundacao.run_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.run_profiles FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fundacao.run_profiles
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT ON fundacao.run_profiles TO datacube_app;
RESET ROLE;
