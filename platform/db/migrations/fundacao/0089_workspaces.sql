-- DAT-248 (slice 1): account workspaces record. Workspace = (tenant, workspace_id); so far it only existed as column.
-- The isolation between workspaces of the same tenant continues by filter + policy (ADR-28); the RLS of this table is by tenant.
SET LOCAL ROLE fundacao_owner;
CREATE TABLE fundacao.workspaces (
  tenant_id    fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  state        text NOT NULL DEFAULT 'active' CHECK (state IN ('provisioning','active','failed','deleting')),
  revision     integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_by   text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id),
  CONSTRAINT workspaces_name_unique UNIQUE (tenant_id, name)
);
ALTER TABLE fundacao.workspaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.workspaces FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fundacao.workspaces USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE ON fundacao.workspaces TO datacube_app;
RESET ROLE;
-- Idempotent Backfill (migratory, superuser role: ignores RLS): the workspace `default` of each tenant that already exists,
-- with the name coming from workspace_settings when there is. New installation wins the line in bootstrap and first administrator.
INSERT INTO fundacao.workspaces (tenant_id, workspace_id, name, created_by)
SELECT t.tenant_id, 'default', coalesce(nullif(btrim((SELECT s.name FROM fundacao.workspace_settings s WHERE s.tenant_id = t.tenant_id AND s.workspace_id = 'default')), ''), 'default'), 'migration'
  FROM (SELECT tenant_id FROM fundacao.memberships UNION SELECT tenant_id FROM fundacao.workspace_settings) t
ON CONFLICT (tenant_id, workspace_id) DO NOTHING;
