-- DAT-248 (Account console › Settings › Feature enablement): account switches on the server.
-- One line per account (tenant) with the switches that the administrator has already changed (jsonb: key -> boolean) and the current revision;
-- which has never been changed is worth the resource pattern. The history is only of inclusion: a line by change.
SET LOCAL ROLE fundacao_owner;
CREATE TABLE fundacao.account_features (
  tenant_id  fundacao.identifier PRIMARY KEY,
  flags      jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(flags) = 'object' AND octet_length(flags::text) <= 4096),
  revision   integer NOT NULL CHECK (revision >= 1),
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE fundacao.account_feature_history (
  tenant_id  fundacao.identifier NOT NULL,
  revision   integer NOT NULL CHECK (revision >= 1),
  feature    text NOT NULL CHECK (feature ~ '^[a-z][a-z_]{0,63}$'),
  enabled    boolean NOT NULL,
  actor      text NOT NULL,
  at         timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, revision)
);
ALTER TABLE fundacao.account_features ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.account_features FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fundacao.account_features USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
ALTER TABLE fundacao.account_feature_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.account_feature_history FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fundacao.account_feature_history USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE ON fundacao.account_features TO datacube_app;
GRANT SELECT, INSERT ON fundacao.account_feature_history TO datacube_app;
RESET ROLE;
