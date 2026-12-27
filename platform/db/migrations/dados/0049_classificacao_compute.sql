-- DAT-248 (GOV-08): Compute for Data Classification scans. A software (duckdb engine computer pool) for scan sample
-- readings; without line or with null pool is worth the installation engine (any ready warehouse that the scan
-- owner can use), as before. Addition: new table.
SET LOCAL ROLE dados_owner;

CREATE TABLE dados.data_classification_settings (
  tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
  compute_pool_id fundacao.identifier,
  revision integer NOT NULL CHECK (revision > 0), updated_by fundacao.identifier NOT NULL, updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id)
);
ALTER TABLE dados.data_classification_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.data_classification_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.data_classification_settings USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE ON dados.data_classification_settings TO datacube_app;
RESET ROLE;
