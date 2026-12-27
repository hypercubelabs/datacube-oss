-- DAT-248 (CMP-05, slice 5): Lakebase branches. Each branch is a PostgreSQL database itself on the same server, created
-- by copy (CREATE DATABASE ... TEMPLATE) of the project database, which is the implicit branch production (there is no line here).
-- branch is <physical>_b_<12 hex> and comes only from the server. Delete project deletes branches (ON DELETE CASCADE); API deletes databases before.
SET LOCAL ROLE dados_owner;

CREATE TABLE dados.lakebase_branches (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  project_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  name text NOT NULL CHECK (name ~ '^[a-z0-9-]{1,63}$' AND name <> 'production'),
  -- In this slice every branch is born of production.
  parent text NOT NULL DEFAULT 'production' CHECK (parent = 'production'),
  database text NOT NULL CHECK (database ~ '^lb_[0-9a-f]{16}_b_[0-9a-f]{12}$'),
  compute_state text NOT NULL DEFAULT 'ACTIVE' CHECK (compute_state IN ('ACTIVE', 'SUSPENDED')),
  compute_changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_by fundacao.identifier NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  PRIMARY KEY (tenant_id, workspace_id, project_id, branch_id),
  UNIQUE (tenant_id, workspace_id, project_id, name),
  -- Like the physical name of the project, branch is unique on the entire Postgres server.
  UNIQUE (database),
  FOREIGN KEY (tenant_id, workspace_id, project_id) REFERENCES dados.lakebase_projects (tenant_id, workspace_id, project_id) ON DELETE CASCADE
);
ALTER TABLE dados.lakebase_branches ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.lakebase_branches FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.lakebase_branches USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE, DELETE ON dados.lakebase_branches TO datacube_app;

RESET ROLE;
