-- DAT-70: Versioned descriptions of catalog, schema and table; comment and tags per column.
-- The column table belongs to the Data group and is protected by the tenant as all other tables in the catalog.
SET LOCAL ROLE dados_owner;
ALTER TABLE dados.catalogs
  ADD COLUMN description text,
  ADD COLUMN metadata_revision integer NOT NULL DEFAULT 1 CHECK (metadata_revision >= 1),
  ADD CONSTRAINT catalogs_description_size CHECK (description IS NULL OR char_length(description) <= 2000);

ALTER TABLE dados.schemas
  ADD COLUMN description text,
  ADD COLUMN metadata_revision integer NOT NULL DEFAULT 1 CHECK (metadata_revision >= 1),
  ADD CONSTRAINT schemas_description_size CHECK (description IS NULL OR char_length(description) <= 2000);

ALTER TABLE dados.table_names
  ADD COLUMN description text,
  ADD COLUMN tags text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN metadata_revision integer NOT NULL DEFAULT 1 CHECK (metadata_revision >= 1),
  ADD CONSTRAINT table_names_description_size CHECK (description IS NULL OR char_length(description) <= 2000),
  ADD CONSTRAINT table_names_tags_size CHECK (cardinality(tags) <= 20);

CREATE TABLE dados.table_column_metadata (
  tenant_id text NOT NULL,
  workspace_id text NOT NULL,
  catalog_name text NOT NULL,
  schema_name text NOT NULL,
  table_name text NOT NULL,
  column_name text NOT NULL,
  comment text,
  tags text[] NOT NULL DEFAULT '{}'::text[],
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, catalog_name, schema_name, table_name, column_name),
  FOREIGN KEY (tenant_id, workspace_id, catalog_name, schema_name, table_name)
    REFERENCES dados.table_names (tenant_id, workspace_id, catalog_name, schema_name, table_name) ON DELETE CASCADE,
  CHECK (char_length(column_name) BETWEEN 1 AND 128),
  CHECK (comment IS NULL OR char_length(comment) <= 2000),
  CHECK (cardinality(tags) <= 20)
);
ALTER TABLE dados.table_column_metadata ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.table_column_metadata FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.table_column_metadata
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
GRANT SELECT, INSERT, UPDATE ON dados.table_column_metadata TO datacube_app;
GRANT UPDATE (description, metadata_revision) ON dados.catalogs, dados.schemas TO datacube_app;
GRANT UPDATE (description, tags, metadata_revision) ON dados.table_names TO datacube_app;
RESET ROLE;
