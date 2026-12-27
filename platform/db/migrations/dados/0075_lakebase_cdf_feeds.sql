-- DAT-248 (CMP-05, Lakebase CDF) slice 2: feed by Lakebase Postgres schema for history tables in the Catalog.
-- The feed guard the origin (project, branch, database, schema), the destination (catalogue and schema of UC), who started (writing in the Catalog always runs with
-- his identity, revalided at each cycle), the replication slot, LSN already recorded and charged (confirmed_lsn) and the batch on recording (pending_lsn).
-- Each table saves the destination, status, snapshot cursor and run that is recording. Delete project or branch deletes the registration; API deletes the slot first.
SET LOCAL ROLE dados_owner;

CREATE TABLE dados.lakebase_cdf_feeds (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  feed_id uuid NOT NULL,
  project_id uuid NOT NULL,
  branch_id uuid,
  branch_name text NOT NULL,
  database_name text NOT NULL,
  source_schema text NOT NULL,
  target_catalog text NOT NULL,
  target_schema text NOT NULL,
  created_by fundacao.identifier NOT NULL,
  created_by_kind text NOT NULL CHECK (created_by_kind IN ('human', 'service')),
  created_purpose text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  state text NOT NULL CHECK (state IN ('STARTING', 'SNAPSHOTTING', 'STREAMING', 'FAILED', 'DISABLED')),
  message text CHECK (message IS NULL OR char_length(message) <= 2000),
  slot_name text,
  consistent_lsn text,
  -- Last commit LSN already recorded in the Catalog (and charged in slot).
  confirmed_lsn text,
  -- Lot in recording: the limit (commit LSN) of what the pending runs load. Redeliver reload only so far.
  pending_lsn text,
  last_batch_at timestamptz,
  next_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  PRIMARY KEY (tenant_id, workspace_id, feed_id),
  FOREIGN KEY (tenant_id, workspace_id, project_id) REFERENCES dados.lakebase_projects (tenant_id, workspace_id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, workspace_id, project_id, branch_id) REFERENCES dados.lakebase_branches (tenant_id, workspace_id, project_id, branch_id) ON DELETE CASCADE
);
-- An active feed by origin schema (branch null counts as production).
CREATE UNIQUE INDEX lakebase_cdf_feeds_source ON dados.lakebase_cdf_feeds
  (tenant_id, workspace_id, project_id, coalesce(branch_id, '00000000-0000-0000-0000-000000000000'::uuid), source_schema) WHERE state <> 'DISABLED';
CREATE INDEX lakebase_cdf_feeds_work ON dados.lakebase_cdf_feeds (tenant_id, next_at) WHERE state IN ('STARTING', 'SNAPSHOTTING', 'STREAMING');

CREATE TABLE dados.lakebase_cdf_tables (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  feed_id uuid NOT NULL,
  source_table text NOT NULL,
  target_table text,
  dataset_id text,
  state text NOT NULL CHECK (state IN ('Snapshotting', 'Streaming', 'Failed', 'Skipped')),
  message text CHECK (message IS NULL OR char_length(message) <= 2000),
  -- Columns of origin: name, Postgres type and logical type in history.
  columns jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- Snapshot: ctid of the last line already recorded (null = from the beginning).
  snapshot_cursor text,
  rows_written bigint NOT NULL DEFAULT 0 CHECK (rows_written >= 0),
  last_lsn text,
  -- Run recording the snapshot page or batch of changes, and what the next step needs.
  pending_run_id text,
  pending_kind text CHECK (pending_kind IS NULL OR pending_kind IN ('snapshot', 'changes')),
  pending_rows integer,
  pending_cursor text,
  pending_last boolean,
  attempts integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, feed_id, source_table),
  FOREIGN KEY (tenant_id, workspace_id, feed_id) REFERENCES dados.lakebase_cdf_feeds (tenant_id, workspace_id, feed_id) ON DELETE CASCADE
);

ALTER TABLE dados.lakebase_cdf_feeds ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.lakebase_cdf_feeds FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.lakebase_cdf_feeds USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE, DELETE ON dados.lakebase_cdf_feeds TO datacube_app;
ALTER TABLE dados.lakebase_cdf_tables ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.lakebase_cdf_tables FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.lakebase_cdf_tables USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE, DELETE ON dados.lakebase_cdf_tables TO datacube_app;

-- The scheduler (datacube_system) only discovers which tenants have walking feed: without reading source, destination or message.
CREATE POLICY system_cdf_work ON dados.lakebase_cdf_feeds FOR SELECT TO datacube_system USING (state IN ('STARTING', 'SNAPSHOTTING', 'STREAMING'));
GRANT SELECT (tenant_id, state) ON dados.lakebase_cdf_feeds TO datacube_system;
CREATE FUNCTION dados.lakebase_cdf_due_tenants() RETURNS TABLE (tenant_id text)
  LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog, dados AS $$
    SELECT DISTINCT f.tenant_id::text FROM dados.lakebase_cdf_feeds f WHERE f.state IN ('STARTING', 'SNAPSHOTTING', 'STREAMING') ORDER BY 1
  $$;
REVOKE ALL ON FUNCTION dados.lakebase_cdf_due_tenants() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dados.lakebase_cdf_due_tenants() TO datacube_system;

RESET ROLE;
