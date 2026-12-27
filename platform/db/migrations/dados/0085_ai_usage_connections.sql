-- DAT-248 (CON-12, slice 2): "Anthropic/OpenAI usage" card connection. Only store metadata and the secret reference in the vault; the Admin API key never stays here.
-- Workspace isolation guaranteed by the database (same policy RESTRICTIVE of the other workspace-local tables); static SQL without EXECUTE.
SET LOCAL ROLE dados_owner;
CREATE TABLE dados.ai_usage_connections (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  connection_id fundacao.identifier NOT NULL,
  provider text NOT NULL CHECK (provider IN ('anthropic','openai')),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 128),
  secret_ref jsonb NOT NULL CHECK (jsonb_typeof(secret_ref)='object'),
  owner_subject_id fundacao.identifier NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id,workspace_id,connection_id)
);
ALTER TABLE dados.ai_usage_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.ai_usage_connections FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.ai_usage_connections
  USING (tenant_id=nullif(current_setting('app.tenant_id',true),''))
  WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),''));
CREATE POLICY workspace_isolation ON dados.ai_usage_connections AS RESTRICTIVE FOR ALL USING (nullif(current_setting('app.workspace_id', true), '') IS NULL OR workspace_id = current_setting('app.workspace_id', true)) WITH CHECK (nullif(current_setting('app.workspace_id', true), '') IS NULL OR workspace_id = current_setting('app.workspace_id', true));
GRANT SELECT,INSERT ON dados.ai_usage_connections TO datacube_app;
RESET ROLE;
