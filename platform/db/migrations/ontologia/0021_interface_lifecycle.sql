-- Separate state: the published verses remain immutable.
SET LOCAL ROLE ontologia_owner;
CREATE TABLE ontologia.object_interface_lifecycle (
 tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
 interface_id fundacao.identifier NOT NULL, revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 archived_at timestamptz, archived_by fundacao.identifier,
 PRIMARY KEY(tenant_id,workspace_id,interface_id),
 CHECK((archived_at IS NULL)=(archived_by IS NULL))
);
ALTER TABLE ontologia.object_interface_lifecycle ENABLE ROW LEVEL SECURITY;
ALTER TABLE ontologia.object_interface_lifecycle FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ontologia.object_interface_lifecycle USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT ON ontologia.object_interface_lifecycle TO datacube_app;
GRANT UPDATE(revision,archived_at,archived_by) ON ontologia.object_interface_lifecycle TO datacube_app;
RESET ROLE;
