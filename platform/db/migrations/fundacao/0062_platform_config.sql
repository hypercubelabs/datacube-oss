-- DAT-179 T7: Platform configuration (Tess model, Decision API, e-mail, OAuth connector apps), separated from models and APIs of IA/ML screens.
-- One line per field with the current version, the source (env, admin) and, for secret, only the secretRef of the vault; the history is only of inclusion.
-- Never keep a secret value: the text is encrypted in the vault (fundacao.secrets, ids `platform.*`).
SET LOCAL ROLE fundacao_owner;
CREATE TABLE fundacao.platform_settings (
  tenant_id       fundacao.identifier NOT NULL,
  setting_key     text NOT NULL CHECK (setting_key ~ '^[a-z0-9][a-z0-9_.-]{0,95}$'),
  value           text CHECK (value IS NULL OR length(value) <= 2048),
  secret_ref      jsonb,
  origin          text NOT NULL CHECK (origin IN ('env','admin')),
  version         integer NOT NULL CHECK (version >= 1),
  applied_version integer NOT NULL DEFAULT 0 CHECK (applied_version >= 0),
  updated_by      text NOT NULL,
  updated_at      timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, setting_key)
);
CREATE TABLE fundacao.platform_settings_history (
  tenant_id    fundacao.identifier NOT NULL,
  setting_key  text NOT NULL,
  version      integer NOT NULL CHECK (version >= 1),
  action       text NOT NULL CHECK (action IN ('set','rotate','revoke','rollback','env_apply','env_release')),
  value        text,
  secret_ref   jsonb,
  origin       text NOT NULL CHECK (origin IN ('env','admin')),
  actor        text NOT NULL,
  at           timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, setting_key, version)
);
ALTER TABLE fundacao.platform_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.platform_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fundacao.platform_settings USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
ALTER TABLE fundacao.platform_settings_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.platform_settings_history FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fundacao.platform_settings_history USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE ON fundacao.platform_settings TO datacube_app;
GRANT SELECT, INSERT ON fundacao.platform_settings_history TO datacube_app;
RESET ROLE;
