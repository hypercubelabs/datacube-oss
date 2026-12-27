-- dados/0004: Catalog, schema and table name (DAT-55), as in Catalog Explorer: catalog.schema.table.
-- Three tables of the Data group, each canonical_storage of a new concept of the same owner:
--   dados.catalogs catalog Catalog concept (single name by workspace; installation is born with `workspace`)
--   dados.schemas concept catalog-schema CatalogSchema (single name within the catalog; installation is born with `default`)
--   dados.table_names concept table the name catalog.schema.table of each tabular dataset (one name per dataset and one dataset by name)
-- The dataset itself continues in fundacao.assets and dados.datasets; here only the name lives. Nothing is deleted (the deletion is from the ledger); the name only changes dataset
-- when the intake creates a new version of schema (the name goes to point to the new dataset).
-- This migration runs like the migrating role (superuser), such as dados/0001.

SET LOCAL ROLE dados_owner;

CREATE TABLE dados.catalogs (
  tenant_id        fundacao.identifier NOT NULL,
  workspace_id     fundacao.identifier NOT NULL,
  catalog_name     text NOT NULL CHECK (catalog_name ~ '^[a-z0-9][a-z0-9_]{0,62}$'),
  owner_subject_id fundacao.identifier NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, catalog_name)
);

CREATE TABLE dados.schemas (
  tenant_id        fundacao.identifier NOT NULL,
  workspace_id     fundacao.identifier NOT NULL,
  catalog_name     text NOT NULL,
  schema_name      text NOT NULL CHECK (schema_name ~ '^[a-z0-9][a-z0-9_]{0,62}$'),
  owner_subject_id fundacao.identifier NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, catalog_name, schema_name),
  FOREIGN KEY (tenant_id, workspace_id, catalog_name) REFERENCES dados.catalogs (tenant_id, workspace_id, catalog_name)
);

CREATE TABLE dados.table_names (
  tenant_id        fundacao.identifier NOT NULL,
  workspace_id     fundacao.identifier NOT NULL,
  catalog_name     text NOT NULL,
  schema_name      text NOT NULL,
  table_name       text NOT NULL CHECK (table_name ~ '^[a-z0-9][a-z0-9_]{0,62}$'),
  dataset_id       fundacao.identifier NOT NULL,
  created_by       fundacao.identifier NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, catalog_name, schema_name, table_name),
  -- A dataset has a single name; the name points to a single dataset.
  UNIQUE (tenant_id, workspace_id, dataset_id),
  FOREIGN KEY (tenant_id, workspace_id, catalog_name, schema_name) REFERENCES dados.schemas (tenant_id, workspace_id, catalog_name, schema_name)
);

ALTER TABLE dados.catalogs ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.catalogs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.catalogs
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

ALTER TABLE dados.schemas ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.schemas FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.schemas
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

ALTER TABLE dados.table_names ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.table_names FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.table_names
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

-- Minimum privileges: catalogue and schema are only INSERT and SELECT; the name of the table only changes dataset (new version of schema for ingestion).
GRANT SELECT, INSERT ON dados.catalogs TO datacube_app;
GRANT SELECT, INSERT ON dados.schemas TO datacube_app;
GRANT SELECT, INSERT ON dados.table_names TO datacube_app;
GRANT UPDATE (dataset_id) ON dados.table_names TO datacube_app;

RESET ROLE;
