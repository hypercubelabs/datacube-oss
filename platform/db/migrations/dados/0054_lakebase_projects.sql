-- DAT-279 (CMP-05, SHL-07, E6-25) provisions Lakebase Postgres projects.
-- Each row represents one database on the server configured through DATACUBE_LAKEBASE_ADMIN_URL.
-- The API creates a database named <physical>, an owner role named <physical>_owner and a role per user named
-- <physical>_u_<hash>. The vault stores the owner password. The owner_secret field holds only its reference.
-- Postgres enforces the one-hour token lifetime with VALID UNTIL. Datacube does not store the user token.
-- Deleting a project drops the database and its roles, removes this row and invalidates access through the deletion ledger.
SET LOCAL ROLE dados_owner;

CREATE TABLE dados.lakebase_projects (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  project_id uuid NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 63 AND name !~ '[[:cntrl:]]'),
  pg_version text NOT NULL CHECK (pg_version IN ('16', '17', '18')),
  physical text NOT NULL CHECK (physical ~ '^lb_[0-9a-f]{16}$'),
  state text NOT NULL CHECK (state IN ('provisioning', 'ready', 'failed')),
  message text CHECK (message IS NULL OR length(message) <= 2000),
  compute_state text NOT NULL DEFAULT 'ACTIVE' CHECK (compute_state IN ('ACTIVE', 'SUSPENDED')),
  compute_changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  owner_secret jsonb CHECK (owner_secret IS NULL OR jsonb_typeof(owner_secret) = 'object'),
  -- Roles per person already created on the server: [{subjectId, scroll, displayName}] (no password or token).
  identity_roles jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(identity_roles) = 'array' AND jsonb_array_length(identity_roles) <= 200),
  created_by fundacao.identifier NOT NULL,
  created_by_kind text NOT NULL CHECK (created_by_kind IN ('human', 'service')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  PRIMARY KEY (tenant_id, workspace_id, project_id),
  UNIQUE (tenant_id, workspace_id, name),
  -- The physical name is from the entire Postgres server, so it's unique among all tenants.
  UNIQUE (physical)
);
ALTER TABLE dados.lakebase_projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.lakebase_projects FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.lakebase_projects USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE, DELETE ON dados.lakebase_projects TO datacube_app;

RESET ROLE;
