-- External metadata lineage (DAT-248, round 3): "Create lineage relationship" connects the external object to a catalog table (by dataset,
-- which survives to rename) or to another External metadata, upstream or downstream, with column mapping and properties. Additive: new table.
SET LOCAL ROLE dados_owner;

CREATE TABLE dados.external_lineage (
  tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL, lineage_id fundacao.identifier NOT NULL,
  metadata_id fundacao.identifier NOT NULL,
  direction text NOT NULL CHECK (direction IN ('upstream','downstream')),
  target_kind text NOT NULL CHECK (target_kind IN ('table','external_metadata')),
  target_id fundacao.identifier NOT NULL,
  column_mappings jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(column_mappings) = 'array' AND jsonb_array_length(column_mappings) <= 1000),
  properties jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(properties) = 'object'),
  created_by fundacao.identifier NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(), deleted_at timestamptz, deleted_by fundacao.identifier,
  PRIMARY KEY (tenant_id, workspace_id, lineage_id),
  FOREIGN KEY (tenant_id, workspace_id, metadata_id) REFERENCES dados.external_metadata (tenant_id, workspace_id, metadata_id),
  CHECK (NOT (target_kind = 'external_metadata' AND target_id = metadata_id))
);
-- A live connection by pair and direction; the list of an External metadata and the search for the target (graph) read by index.
CREATE UNIQUE INDEX external_lineage_live ON dados.external_lineage (tenant_id, workspace_id, metadata_id, direction, target_kind, target_id) WHERE deleted_at IS NULL;
CREATE INDEX external_lineage_target ON dados.external_lineage (tenant_id, workspace_id, target_kind, target_id) WHERE deleted_at IS NULL;

ALTER TABLE dados.external_lineage ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.external_lineage FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.external_lineage USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE ON dados.external_lineage TO datacube_app;
RESET ROLE;
