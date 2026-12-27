-- DAT-84: Private preferences and workspace configuration.
SET LOCAL ROLE fundacao_owner;
CREATE TABLE fundacao.preferences (
  tenant_id text NOT NULL, workspace_id text NOT NULL, subject_id text NOT NULL,
  theme text NOT NULL CHECK (theme IN ('light','dark','system')), locale text NOT NULL,
  timezone text NOT NULL, date_format text NOT NULL CHECK (date_format IN ('locale','yyyy-MM-dd','dd/MM/yyyy','MM/dd/yyyy')),
  shortcuts jsonb NOT NULL DEFAULT '{}'::jsonb, revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, subject_id)
);
CREATE TABLE fundacao.workspace_settings (
  tenant_id text NOT NULL, workspace_id text NOT NULL, name text NOT NULL, default_timezone text NOT NULL,
  query_limits jsonb NOT NULL, trash_retention_days integer NOT NULL DEFAULT 30 CHECK (trash_retention_days BETWEEN 1 AND 3650),
  creation_permissions jsonb NOT NULL DEFAULT '{}'::jsonb, revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(), PRIMARY KEY (tenant_id, workspace_id)
);
ALTER TABLE fundacao.preferences ENABLE ROW LEVEL SECURITY; ALTER TABLE fundacao.preferences FORCE ROW LEVEL SECURITY;
ALTER TABLE fundacao.workspace_settings ENABLE ROW LEVEL SECURITY; ALTER TABLE fundacao.workspace_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY preferences_tenant ON fundacao.preferences USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
CREATE POLICY workspace_settings_tenant ON fundacao.workspace_settings USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE ON fundacao.preferences, fundacao.workspace_settings TO datacube_app;
RESET ROLE;
