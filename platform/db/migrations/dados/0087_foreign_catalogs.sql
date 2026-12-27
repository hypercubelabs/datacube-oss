-- DAT-248 (CON-05, slice 5): foreign catalog (Lakehouse Federation) on a tested database-connection.
-- dados.foreign_catalogs: The metastore catalog (line dados.catalogs) that points to the connection and revision of it used in the discovery.
-- dados.foreign_tables: Each table discovered, with the dataset (fundacao.assets, without snapshot) that carries the policy of SELECT and the name in dados.table_names.
-- Metastore objects, such as catalogs/schemas/table_names: read from another workspace by the catalog link (withWorkspaceScope), so only RLS by tenant.
-- The federated query is a database operation (kind federated-query) in the worker: CHECK of dados.database_operations starts to accept it.
-- Static SQL, without EXECUTE or SELECT INTO.
SET LOCAL ROLE dados_owner;
CREATE TABLE dados.foreign_catalogs (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  catalog_name text NOT NULL CHECK (catalog_name ~ '^[a-z0-9][a-z0-9_]{0,62}$'),
  connection_id fundacao.identifier NOT NULL,
  connection_revision integer NOT NULL CHECK (connection_revision > 0),
  discovery_operation_id fundacao.identifier NOT NULL,
  owner_subject_id fundacao.identifier NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, catalog_name),
  FOREIGN KEY (tenant_id, workspace_id, catalog_name) REFERENCES dados.catalogs (tenant_id, workspace_id, catalog_name),
  FOREIGN KEY (tenant_id, workspace_id, connection_id) REFERENCES dados.database_connections (tenant_id, workspace_id, connection_id)
);
CREATE TABLE dados.foreign_tables (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  catalog_name text NOT NULL,
  schema_name text NOT NULL CHECK (schema_name ~ '^[a-z0-9][a-z0-9_]{0,62}$'),
  table_name text NOT NULL CHECK (table_name ~ '^[a-z0-9][a-z0-9_]{0,62}$'),
  dataset_id fundacao.identifier NOT NULL,
  source_schema text NOT NULL CHECK (length(source_schema) BETWEEN 1 AND 128),
  source_table text NOT NULL CHECK (length(source_table) BETWEEN 1 AND 128),
  columns jsonb NOT NULL CHECK (jsonb_typeof(columns) = 'array'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, catalog_name, schema_name, table_name),
  UNIQUE (tenant_id, workspace_id, dataset_id),
  FOREIGN KEY (tenant_id, workspace_id, catalog_name) REFERENCES dados.foreign_catalogs (tenant_id, workspace_id, catalog_name)
);
ALTER TABLE dados.foreign_catalogs ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.foreign_catalogs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.foreign_catalogs
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
ALTER TABLE dados.foreign_tables ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.foreign_tables FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.foreign_tables
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE, DELETE ON dados.foreign_catalogs TO datacube_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON dados.foreign_tables TO datacube_app;
ALTER TABLE dados.database_operations DROP CONSTRAINT database_operations_kind_check;
ALTER TABLE dados.database_operations ADD CONSTRAINT database_operations_kind_check CHECK (kind IN ('test', 'ingestion', 'federated-query'));
RESET ROLE;
