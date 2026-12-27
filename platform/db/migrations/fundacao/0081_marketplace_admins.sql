-- DAT-287: Marketplace admin is an explicit account role; it does not grant Account admin or workspace administration.
SET LOCAL ROLE fundacao_owner;
CREATE TABLE fundacao.marketplace_admins (
  tenant_id fundacao.identifier NOT NULL,
  subject_id text NOT NULL CHECK (subject_id ~ '^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,127}$'),
  granted_by text NOT NULL,
  granted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  revoked_at timestamptz,
  PRIMARY KEY (tenant_id, subject_id)
);
ALTER TABLE fundacao.marketplace_admins ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.marketplace_admins FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fundacao.marketplace_admins
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE ON fundacao.marketplace_admins TO datacube_app;
RESET ROLE;
