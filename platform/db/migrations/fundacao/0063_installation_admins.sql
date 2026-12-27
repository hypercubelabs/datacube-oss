-- DAT-179 T7: Installation administrator, distinct role of the workspace admin (account design, DAT-166: who completed the initial installation manages the account).
-- Explicit grant, with origin (bootstrap = first administrator proved by the trail; grant = granted later) and revocation. It is not born from group or token.
SET LOCAL ROLE fundacao_owner;
CREATE TABLE fundacao.installation_admins (
  tenant_id   fundacao.identifier NOT NULL,
  subject_id  text NOT NULL CHECK (subject_id ~ '^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,127}$'),
  origin      text NOT NULL CHECK (origin IN ('bootstrap','grant')),
  granted_by  text NOT NULL,
  granted_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  revoked_at  timestamptz,
  PRIMARY KEY (tenant_id, subject_id)
);
ALTER TABLE fundacao.installation_admins ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.installation_admins FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fundacao.installation_admins USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE ON fundacao.installation_admins TO datacube_app;
RESET ROLE;
