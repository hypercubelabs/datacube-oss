-- DAT-248 (CON-06, consumer, slice 2): catalogue created from a share of an imported OpenSharing provider ("Create catalog" in Providers).
-- dados.open_sharing_catalogs: The metastore catalog (line dados.catalogs) that points to the provider and share.
-- dados.open_sharing_tables: each share table, with the dataset (fundacao.assets, without snapshot, like foreign tables) that carries the SELECT
-- policy and the name in dados.table_names, plus the schema and table names in the share and schemaString columns of the protocol. Read only: data never enter here.
-- Metastore objects, read from another workspace by the catalog link: RLS by tenant. The removed provider leaves the catalogue unsourced (provider_id without FK).
-- Static SQL, without EXECUTE or SELECT INTO.
SET LOCAL ROLE dados_owner;
CREATE TABLE dados.open_sharing_catalogs (
 tenant_id fundacao.identifier NOT NULL,
 workspace_id fundacao.identifier NOT NULL,
 catalog_name text NOT NULL CHECK (catalog_name ~ '^[a-z0-9][a-z0-9_]{0,62}$'),
 provider_id fundacao.identifier NOT NULL,
 share_name text NOT NULL CHECK (length(share_name) BETWEEN 1 AND 255),
 owner_subject_id fundacao.identifier NOT NULL,
 revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY (tenant_id, workspace_id, catalog_name),
 FOREIGN KEY (tenant_id, workspace_id, catalog_name) REFERENCES dados.catalogs (tenant_id, workspace_id, catalog_name)
);
CREATE TABLE dados.open_sharing_tables (
 tenant_id fundacao.identifier NOT NULL,
 workspace_id fundacao.identifier NOT NULL,
 catalog_name text NOT NULL,
 schema_name text NOT NULL CHECK (schema_name ~ '^[a-z0-9][a-z0-9_]{0,62}$'),
 table_name text NOT NULL CHECK (table_name ~ '^[a-z0-9][a-z0-9_]{0,62}$'),
 dataset_id fundacao.identifier NOT NULL,
 share_schema text NOT NULL CHECK (length(share_schema) BETWEEN 1 AND 255),
 share_table text NOT NULL CHECK (length(share_table) BETWEEN 1 AND 255),
 columns jsonb NOT NULL CHECK (jsonb_typeof(columns) = 'array'),
 unsupported_columns jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(unsupported_columns) = 'array'),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY (tenant_id, workspace_id, catalog_name, schema_name, table_name),
 UNIQUE (tenant_id, workspace_id, dataset_id),
 FOREIGN KEY (tenant_id, workspace_id, catalog_name) REFERENCES dados.open_sharing_catalogs (tenant_id, workspace_id, catalog_name)
);
ALTER TABLE dados.open_sharing_catalogs ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.open_sharing_catalogs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.open_sharing_catalogs
 USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
 WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
ALTER TABLE dados.open_sharing_tables ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.open_sharing_tables FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.open_sharing_tables
 USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
 WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE, DELETE ON dados.open_sharing_catalogs TO datacube_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON dados.open_sharing_tables TO datacube_app;
RESET ROLE;
