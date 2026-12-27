-- Linked features belong to the App, not to the deployment or viewer.
SET LOCAL ROLE aplicacoes_owner;
CREATE TABLE aplicacoes.hosted_app_resources (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  app_id uuid NOT NULL,
  alias text NOT NULL CHECK (alias ~ '^[a-z][a-z0-9-]{0,62}$'),
  kind text NOT NULL CHECK (kind = 'sql_warehouse'),
  pool_id fundacao.identifier NOT NULL,
  permission text NOT NULL CHECK (permission IN ('use','manage')),
  created_by fundacao.identifier NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id,workspace_id,app_id,alias),
  FOREIGN KEY (tenant_id,workspace_id,app_id) REFERENCES aplicacoes.hosted_apps (tenant_id,workspace_id,app_id) ON DELETE CASCADE
);
ALTER TABLE aplicacoes.hosted_app_resources ENABLE ROW LEVEL SECURITY;
ALTER TABLE aplicacoes.hosted_app_resources FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON aplicacoes.hosted_app_resources USING (tenant_id = nullif(current_setting('app.tenant_id',true),'')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT,UPDATE,DELETE ON aplicacoes.hosted_app_resources TO datacube_app;
RESET ROLE;
