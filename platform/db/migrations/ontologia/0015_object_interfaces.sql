-- DAT-113: Immutable interface contracts, isolated by tenant.
SET LOCAL ROLE ontologia_owner;
CREATE TABLE ontologia.object_interface_versions (
 tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
 interface_id fundacao.identifier NOT NULL, version_no integer NOT NULL CHECK(version_no>0),
 definition jsonb NOT NULL CHECK(jsonb_typeof(definition)='object'), definition_digest text NOT NULL CHECK(definition_digest ~ '^sha256:[a-f0-9]{64}$'),
 created_by fundacao.identifier NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,workspace_id,interface_id,version_no)
);
ALTER TABLE ontologia.object_interface_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE ontologia.object_interface_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ontologia.object_interface_versions USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT ON ontologia.object_interface_versions TO datacube_app;
RESET ROLE;
