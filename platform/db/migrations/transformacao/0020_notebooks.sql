-- DAT-76. Content and execution belong to Transformation; tree and global versions follow in Catalog.
ALTER ROLE transformacao_owner NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
SET LOCAL ROLE transformacao_owner;
CREATE TABLE transformacao.notebooks (
  tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
  notebook_id fundacao.identifier NOT NULL, current_version text NOT NULL,
  PRIMARY KEY (tenant_id, workspace_id, notebook_id)
);
CREATE TABLE transformacao.notebook_versions (
  tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
  notebook_id fundacao.identifier NOT NULL, version_no integer NOT NULL CHECK (version_no > 0),
  document jsonb NOT NULL CHECK (jsonb_typeof(document) = 'object' AND octet_length(document::text) <= 1048576),
  PRIMARY KEY (tenant_id, workspace_id, notebook_id, version_no),
  FOREIGN KEY (tenant_id, workspace_id, notebook_id) REFERENCES transformacao.notebooks
);
CREATE TABLE transformacao.notebook_executions (
  tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
  notebook_id fundacao.identifier NOT NULL, execution_id fundacao.identifier NOT NULL,
  subject_id fundacao.identifier NOT NULL, revision integer NOT NULL CHECK (revision > 0),
  document jsonb NOT NULL CHECK (jsonb_typeof(document) = 'object'),
  plan jsonb NOT NULL CHECK (jsonb_typeof(plan) = 'array'),
  PRIMARY KEY (tenant_id, workspace_id, execution_id),
  FOREIGN KEY (tenant_id, workspace_id, notebook_id) REFERENCES transformacao.notebooks
);
CREATE TABLE transformacao.notebook_outputs (
  tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
  execution_id fundacao.identifier NOT NULL, cell_id fundacao.identifier NOT NULL,
  run_id fundacao.identifier NOT NULL, attempt_id fundacao.identifier NOT NULL,
  fencing_token bigint NOT NULL CHECK (fencing_token > 0),
  result_digest text NOT NULL CHECK (result_digest ~ '^sha256:[a-f0-9]{64}$'),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object' AND octet_length(payload::text) <= 131072),
  PRIMARY KEY (tenant_id, workspace_id, execution_id, cell_id, attempt_id),
  FOREIGN KEY (tenant_id, workspace_id, execution_id) REFERENCES transformacao.notebook_executions
);
ALTER TABLE transformacao.notebooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE transformacao.notebooks FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON transformacao.notebooks
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT ON transformacao.notebooks TO datacube_app;
ALTER TABLE transformacao.notebook_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE transformacao.notebook_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON transformacao.notebook_versions
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT ON transformacao.notebook_versions TO datacube_app;
ALTER TABLE transformacao.notebook_executions ENABLE ROW LEVEL SECURITY;
ALTER TABLE transformacao.notebook_executions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON transformacao.notebook_executions
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT ON transformacao.notebook_executions TO datacube_app;
ALTER TABLE transformacao.notebook_outputs ENABLE ROW LEVEL SECURITY;
ALTER TABLE transformacao.notebook_outputs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON transformacao.notebook_outputs
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT ON transformacao.notebook_outputs TO datacube_app;
GRANT UPDATE ON transformacao.notebooks, transformacao.notebook_executions TO datacube_app;
RESET ROLE;
