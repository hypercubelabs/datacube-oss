-- External Metadata of Catalog (DAT-248, CAT-09): object of a system outside Datacube (panel, topic, table of another database) registered in
-- the metastore for the lineage. By workspace, with owner; the type of system follows the contract list. Addition: new table.
SET LOCAL ROLE dados_owner;

CREATE TABLE dados.external_metadata (
  tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL, metadata_id fundacao.identifier NOT NULL,
  name text NOT NULL CHECK (name ~ '^[a-z0-9][a-z0-9_]{0,62}$'),
  system_type text NOT NULL CHECK (system_type IN ('amazon_redshift','azure_synapse','confluent','databricks','google_bigquery','kafka','looker','microsoft_fabric','microsoft_sql_server','mongodb','mysql','oracle','other','postgresql','power_bi','salesforce','sap','servicenow','snowflake','tableau','teradata','workday')),
  entity_type text NOT NULL CHECK (length(entity_type) BETWEEN 1 AND 255),
  url text CHECK (url IS NULL OR (length(url) <= 2048 AND url ~ '^https?://[^[:space:]]+$')),
  description text CHECK (description IS NULL OR length(description) <= 1024),
  columns jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(columns) = 'array' AND jsonb_array_length(columns) <= 1000),
  owner_subject_id fundacao.identifier NOT NULL, owner_kind text NOT NULL CHECK (owner_kind IN ('human','service','group')),
  created_by fundacao.identifier NOT NULL, revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(), deleted_at timestamptz,
  PRIMARY KEY (tenant_id, workspace_id, metadata_id)
);
CREATE UNIQUE INDEX external_metadata_live_name ON dados.external_metadata (tenant_id, workspace_id, name) WHERE deleted_at IS NULL;

ALTER TABLE dados.external_metadata ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.external_metadata FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.external_metadata USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE ON dados.external_metadata TO datacube_app;
RESET ROLE;
