-- Authorization on behalf of user (OBO, Databricks Apps "User authorization", CMP-06).
-- App owner declares scopes of a closed list; each person accepts in the first use (consent per person and App, revocable);
-- the runtime receives a short token, issued to that person, attached to the App and scopes. The token is only valid as long as the OBO of the App is
-- connected, the consent exists and the person is a member: everything is checked for each call, then revoke, shut down or remove cuts on time.
SET LOCAL ROLE aplicacoes_owner;
ALTER TABLE aplicacoes.hosted_apps
 ADD COLUMN obo_enabled boolean NOT NULL DEFAULT false,
 ADD COLUMN obo_scopes text[] NOT NULL DEFAULT '{}',
 ADD CONSTRAINT hosted_apps_obo_check CHECK (obo_scopes <@ ARRAY['sql','catalog.read','files.read']::text[] AND cardinality(obo_scopes) <= 3 AND (NOT obo_enabled OR cardinality(obo_scopes) > 0));

CREATE TABLE aplicacoes.hosted_app_user_consents (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  app_id uuid NOT NULL,
  subject_id fundacao.identifier NOT NULL,
  scopes text[] NOT NULL CHECK (cardinality(scopes) BETWEEN 1 AND 3 AND scopes <@ ARRAY['sql','catalog.read','files.read']::text[]),
  accepted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id,workspace_id,app_id,subject_id),
  FOREIGN KEY (tenant_id,workspace_id,app_id) REFERENCES aplicacoes.hosted_apps (tenant_id,workspace_id,app_id) ON DELETE CASCADE
);
CREATE TABLE aplicacoes.hosted_app_user_tokens (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  app_id uuid NOT NULL,
  token_id uuid NOT NULL,
  subject_id fundacao.identifier NOT NULL,
  verifier text NOT NULL CHECK (verifier ~ '^[a-f0-9]{64}$'),
  scopes text[] NOT NULL CHECK (cardinality(scopes) BETWEEN 1 AND 3 AND scopes <@ ARRAY['sql','catalog.read','files.read']::text[]),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  rate_window bigint NOT NULL DEFAULT 0,
  rate_count integer NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id,token_id),
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '15 minutes'),
  FOREIGN KEY (tenant_id,workspace_id,app_id) REFERENCES aplicacoes.hosted_apps (tenant_id,workspace_id,app_id) ON DELETE CASCADE
);
CREATE INDEX hosted_app_user_tokens_expiry ON aplicacoes.hosted_app_user_tokens (tenant_id,workspace_id,app_id,expires_at);
ALTER TABLE aplicacoes.hosted_app_user_consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE aplicacoes.hosted_app_user_consents FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON aplicacoes.hosted_app_user_consents USING (tenant_id = nullif(current_setting('app.tenant_id',true),'')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id',true),''));
CREATE POLICY workspace_isolation ON aplicacoes.hosted_app_user_consents AS RESTRICTIVE FOR ALL USING (nullif(current_setting('app.workspace_id', true), '') IS NULL OR workspace_id = current_setting('app.workspace_id', true)) WITH CHECK (nullif(current_setting('app.workspace_id', true), '') IS NULL OR workspace_id = current_setting('app.workspace_id', true));
GRANT SELECT,INSERT,UPDATE,DELETE ON aplicacoes.hosted_app_user_consents TO datacube_app;
ALTER TABLE aplicacoes.hosted_app_user_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE aplicacoes.hosted_app_user_tokens FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON aplicacoes.hosted_app_user_tokens USING (tenant_id = nullif(current_setting('app.tenant_id',true),'')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id',true),''));
CREATE POLICY workspace_isolation ON aplicacoes.hosted_app_user_tokens AS RESTRICTIVE FOR ALL USING (nullif(current_setting('app.workspace_id', true), '') IS NULL OR workspace_id = current_setting('app.workspace_id', true)) WITH CHECK (nullif(current_setting('app.workspace_id', true), '') IS NULL OR workspace_id = current_setting('app.workspace_id', true));
GRANT SELECT,INSERT,UPDATE,DELETE ON aplicacoes.hosted_app_user_tokens TO datacube_app;
RESET ROLE;
