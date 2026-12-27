SET LOCAL ROLE ontologia_owner;
CREATE TABLE ontologia.writeback_targets (
 tenant_id fundacao.identifier NOT NULL,workspace_id fundacao.identifier NOT NULL,type_id fundacao.identifier NOT NULL,dataset_id fundacao.identifier NOT NULL,
 edit_sequence bigint NOT NULL DEFAULT 1 CHECK(edit_sequence>=0),published_sequence bigint NOT NULL DEFAULT 0 CHECK(published_sequence>=0 AND published_sequence<=edit_sequence),
 state text NOT NULL CHECK(state IN('local_applied','pending','publishing','published','failed')),snapshot jsonb,error_code text,
 created_by fundacao.identifier NOT NULL,updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,workspace_id,type_id), UNIQUE(tenant_id,workspace_id,dataset_id)
);
CREATE TABLE ontologia.writeback_entries (
 tenant_id fundacao.identifier NOT NULL,workspace_id fundacao.identifier NOT NULL,type_id fundacao.identifier NOT NULL,object_id fundacao.identifier NOT NULL,
 object_revision integer NOT NULL CHECK(object_revision>0),edit_sequence bigint NOT NULL CHECK(edit_sequence>0),operation text NOT NULL CHECK(operation IN('upsert','delete')),properties jsonb NOT NULL CHECK(jsonb_typeof(properties)='object'),changed_at timestamptz NOT NULL,
 PRIMARY KEY(tenant_id,workspace_id,type_id,object_id),FOREIGN KEY(tenant_id,workspace_id,type_id) REFERENCES ontologia.writeback_targets(tenant_id,workspace_id,type_id)
);
CREATE TABLE ontologia.writeback_attempts (
 tenant_id fundacao.identifier NOT NULL,workspace_id fundacao.identifier NOT NULL,type_id fundacao.identifier NOT NULL,attempt_id fundacao.identifier NOT NULL,
 run_id fundacao.identifier NOT NULL,snapshot_id fundacao.identifier NOT NULL,expected_snapshot_id fundacao.identifier,through_sequence bigint NOT NULL,
 payload jsonb NOT NULL CHECK(jsonb_typeof(payload)='array'),stage_attempt_id fundacao.identifier,stage_fence bigint,payload_digest text NOT NULL CHECK(payload_digest ~ '^sha256:[a-f0-9]{64}$'),metadata_digest text,
 state text NOT NULL CHECK(state IN('prepared','staged','published','failed')),fence bigint NOT NULL DEFAULT 0,lease_owner fundacao.identifier,lease_until timestamptz,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,workspace_id,attempt_id),FOREIGN KEY(tenant_id,workspace_id,type_id) REFERENCES ontologia.writeback_targets(tenant_id,workspace_id,type_id)
);
CREATE UNIQUE INDEX writeback_one_active_attempt ON ontologia.writeback_attempts(tenant_id,workspace_id,type_id) WHERE state IN('prepared','staged');
ALTER TABLE ontologia.writeback_targets ENABLE ROW LEVEL SECURITY; ALTER TABLE ontologia.writeback_targets FORCE ROW LEVEL SECURITY;
ALTER TABLE ontologia.writeback_entries ENABLE ROW LEVEL SECURITY; ALTER TABLE ontologia.writeback_entries FORCE ROW LEVEL SECURITY;
ALTER TABLE ontologia.writeback_attempts ENABLE ROW LEVEL SECURITY; ALTER TABLE ontologia.writeback_attempts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ontologia.writeback_targets USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
CREATE POLICY tenant_isolation ON ontologia.writeback_entries USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
CREATE POLICY tenant_isolation ON ontologia.writeback_attempts USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT,UPDATE ON ontologia.writeback_targets TO datacube_app;
GRANT SELECT,INSERT,UPDATE ON ontologia.writeback_entries TO datacube_app;
GRANT SELECT,INSERT,UPDATE ON ontologia.writeback_attempts TO datacube_app;
RESET ROLE;
