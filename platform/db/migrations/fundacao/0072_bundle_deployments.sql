-- DAT-248 (WSP-02): deploy de bundles (Databricks Asset Bundles) by the workspace screen.
-- Additive: a new table. Each line connects a bundle feature (folder with databricks.yml + job key + target) to the job created by one
-- person's deploy, for the following deploy update the same job instead of creating another. No existing data changes.
SET LOCAL ROLE fundacao_owner;

CREATE TABLE fundacao.bundle_deployments (
  tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL, folder_id fundacao.identifier NOT NULL,
  target text NOT NULL CHECK (target ~ '^[A-Za-z0-9_-]{1,100}$'),
  subject_id fundacao.identifier NOT NULL,
  resource_key text NOT NULL CHECK (resource_key ~ '^[A-Za-z0-9_-]{1,100}$'),
  job_id fundacao.identifier NOT NULL,
  definition_digest text NOT NULL CHECK (definition_digest ~ '^sha256:[a-f0-9]{64}$'),
  job_revision integer NOT NULL CHECK (job_revision > 0),
  deployed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, folder_id, target, subject_id, resource_key)
);
ALTER TABLE fundacao.bundle_deployments ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.bundle_deployments FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fundacao.bundle_deployments USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE ON fundacao.bundle_deployments TO datacube_app;
RESET ROLE;
