-- DAT-248 (CAT-16, Synced table): Synchronized Catalog table for a Lakebase Postgres database in Snapshot mode.
-- The record guard the origin (Catalogue table and read snapshot), the destination (project, branch, schema and table), the primary key, the mode, who
-- created (the reading of the origin always runs with his identity, revalided to each execution) and the state. Delete the project or branch deletes the record;
-- the API deletes the physical table before. The physical table belongs to the internal role lb_<hex>_sync (NOLOGIN), never to the project owner.
SET LOCAL ROLE dados_owner;

CREATE TABLE dados.lakebase_synced_tables (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  synced_table_id uuid NOT NULL,
  project_id uuid NOT NULL,
  -- null = branch production (the database of the project itself).
  branch_id uuid,
  catalog_name text NOT NULL,
  schema_name text NOT NULL,
  table_name text NOT NULL,
  dataset_id text NOT NULL,
  -- Columns read in creation (name and logical type): the incompatible change of origin asks to recreate (needs_recreate).
  source_columns jsonb NOT NULL,
  -- Catalog snapshot read by last execution.
  source_snapshot jsonb,
  -- Destination: Postgres schema = UC schema; table = same.
  target_schema text NOT NULL,
  target_table text NOT NULL,
  primary_key text[] NOT NULL CHECK (cardinality(primary_key) BETWEEN 1 AND 32),
  mode text NOT NULL CHECK (mode IN ('SNAPSHOT')),
  created_by fundacao.identifier NOT NULL,
  created_by_kind text NOT NULL CHECK (created_by_kind IN ('human', 'service')),
  created_purpose text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  state text NOT NULL CHECK (state IN ('PROVISIONING', 'SYNCING', 'ONLINE', 'FAILED', 'source_access_denied', 'needs_recreate', 'source_deleted')),
  message text CHECK (message IS NULL OR char_length(message) <= 2000),
  -- Running in progress: the run of the engine that reads the origin and when it began.
  run_id text,
  run_started_at timestamptz,
  -- Load in progress (outside the scheduler transaction): the vacancy is worth 45 minutes and then another execution can take over.
  loading_since timestamptz,
  last_synced_at timestamptz,
  rows_synced bigint CHECK (rows_synced IS NULL OR rows_synced >= 0),
  bytes_synced bigint CHECK (bytes_synced IS NULL OR bytes_synced >= 0),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  PRIMARY KEY (tenant_id, workspace_id, synced_table_id),
  FOREIGN KEY (tenant_id, workspace_id, project_id) REFERENCES dados.lakebase_projects (tenant_id, workspace_id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, workspace_id, project_id, branch_id) REFERENCES dados.lakebase_branches (tenant_id, workspace_id, project_id, branch_id) ON DELETE CASCADE
);
-- A physical destination has only one synced table (branch null counts as the production).
CREATE UNIQUE INDEX lakebase_synced_tables_target ON dados.lakebase_synced_tables
  (tenant_id, workspace_id, project_id, coalesce(branch_id, '00000000-0000-0000-0000-000000000000'::uuid), target_schema, target_table);
CREATE INDEX lakebase_synced_tables_source ON dados.lakebase_synced_tables (tenant_id, workspace_id, catalog_name, schema_name, table_name);
CREATE INDEX lakebase_synced_tables_work ON dados.lakebase_synced_tables (tenant_id, updated_at) WHERE state IN ('PROVISIONING', 'SYNCING');

ALTER TABLE dados.lakebase_synced_tables ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.lakebase_synced_tables FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.lakebase_synced_tables USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE, DELETE ON dados.lakebase_synced_tables TO datacube_app;

-- The scheduler (datacube_system) only discovers which tenants have sync to walk: without reading source, destination or message.
CREATE POLICY system_synced_work ON dados.lakebase_synced_tables FOR SELECT TO datacube_system USING (state IN ('PROVISIONING', 'SYNCING'));
GRANT SELECT (tenant_id, state) ON dados.lakebase_synced_tables TO datacube_system;
CREATE FUNCTION dados.lakebase_synced_due_tenants() RETURNS TABLE (tenant_id text)
  LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog, dados AS $$
    SELECT DISTINCT t.tenant_id::text FROM dados.lakebase_synced_tables t WHERE t.state IN ('PROVISIONING', 'SYNCING') ORDER BY 1
  $$;
REVOKE ALL ON FUNCTION dados.lakebase_synced_due_tenants() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dados.lakebase_synced_due_tenants() TO datacube_system;

RESET ROLE;
