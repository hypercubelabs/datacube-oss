-- DAT-55: Catalog DROP TABLE with UNDROP in Recycle Bin window (30 days).
-- dados.dropped_tables save the name that the table had and the metadata of the table and columns (for UNDROP to return all the same); the name leaves dados.table_names at
-- the time of erasing (another table can take it). The dataset itself is just a tonestone in fundacao.assets (deleted_at/deleted_by) until the retention wins: then the purge records the
-- exclusion ledger (purged_at) and physical cleaning of snapshots (dropTable in Polaris and files in S3) runs in the background (cleaned_at), such as volumes.
-- This migration runs like the migrating role (superuser), such as dados/0004.

SET LOCAL ROLE dados_owner;

CREATE TABLE dados.dropped_tables (
  tenant_id        fundacao.identifier NOT NULL,
  workspace_id     fundacao.identifier NOT NULL,
  dataset_id       fundacao.identifier NOT NULL,
  catalog_name     text NOT NULL,
  schema_name      text NOT NULL,
  table_name       text NOT NULL CHECK (table_name ~ '^[a-z0-9][a-z0-9_]{0,62}$'),
  owner_subject_id fundacao.identifier NOT NULL,
  dropped_by       fundacao.identifier NOT NULL,
  dropped_at       timestamptz NOT NULL,
  created_by       fundacao.identifier NOT NULL,
  created_at       timestamptz NOT NULL,
  description      text,
  tags             text[] NOT NULL DEFAULT '{}'::text[],
  metadata_revision integer NOT NULL DEFAULT 1 CHECK (metadata_revision >= 1),
  column_metadata  jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(column_metadata) = 'array'),
  purged_at        timestamptz,
  cleaned_at       timestamptz,
  PRIMARY KEY (tenant_id, workspace_id, dataset_id),
  CHECK (cleaned_at IS NULL OR purged_at IS NOT NULL)
);
CREATE INDEX dropped_tables_pending_cleanup ON dados.dropped_tables (tenant_id, workspace_id, purged_at) WHERE purged_at IS NOT NULL AND cleaned_at IS NULL;

ALTER TABLE dados.dropped_tables ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.dropped_tables FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.dropped_tables
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE, DELETE ON dados.dropped_tables TO datacube_app;

-- Delete the table takes the name of dados.table_names (the metadata line of the columns leaves together, by cascade, after copied to dropped_tables).
GRANT DELETE ON dados.table_names TO datacube_app;

RESET ROLE;
