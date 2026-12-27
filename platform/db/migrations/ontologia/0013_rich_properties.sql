-- DAT-115: Immutable reusable definitions; the published version is the contract that types of objects pin.
-- canonical_storage: ValueType/SharedProperty -> ontologia.rich_property_versions.
SET LOCAL ROLE ontologia_owner;

CREATE TABLE ontologia.rich_property_versions (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  kind text NOT NULL CHECK (kind IN ('value-type','shared-property')),
  property_id fundacao.identifier NOT NULL,
  version_no integer NOT NULL CHECK (version_no > 0),
  definition jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object'),
  definition_digest text NOT NULL CHECK (definition_digest ~ '^sha256:[a-f0-9]{64}$'),
  created_by fundacao.identifier NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, kind, property_id, version_no)
);
CREATE INDEX rich_property_versions_head ON ontologia.rich_property_versions (tenant_id, workspace_id, kind, property_id, version_no DESC);
ALTER TABLE ontologia.rich_property_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE ontologia.rich_property_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ontologia.rich_property_versions
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT ON ontologia.rich_property_versions TO datacube_app;

RESET ROLE;
