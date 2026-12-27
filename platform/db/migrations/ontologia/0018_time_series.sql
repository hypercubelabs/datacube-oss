SET LOCAL ROLE ontologia_owner;
CREATE TABLE ontologia.time_series_state (
 tenant_id fundacao.identifier NOT NULL,workspace_id fundacao.identifier NOT NULL,type_id fundacao.identifier NOT NULL,property_name fundacao.identifier NOT NULL,
 generation uuid,source_snapshot jsonb,type_version integer,mapping_digest text,watermark timestamptz,last_error text,next_attempt_at timestamptz,
 PRIMARY KEY(tenant_id,workspace_id,type_id,property_name)
);
CREATE TABLE ontologia.time_series_points (
 tenant_id fundacao.identifier NOT NULL,workspace_id fundacao.identifier NOT NULL,type_id fundacao.identifier NOT NULL,property_name fundacao.identifier NOT NULL,
 generation uuid NOT NULL,series_key text NOT NULL,instant timestamptz NOT NULL,value jsonb NOT NULL,
 PRIMARY KEY(tenant_id,workspace_id,type_id,property_name,generation,series_key,instant)
);
ALTER TABLE ontologia.time_series_state ENABLE ROW LEVEL SECURITY;ALTER TABLE ontologia.time_series_state FORCE ROW LEVEL SECURITY;
ALTER TABLE ontologia.time_series_points ENABLE ROW LEVEL SECURITY;ALTER TABLE ontologia.time_series_points FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ontologia.time_series_state USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
CREATE POLICY tenant_isolation ON ontologia.time_series_points USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT,UPDATE,DELETE ON ontologia.time_series_state TO datacube_app;
GRANT SELECT,INSERT,DELETE ON ontologia.time_series_points TO datacube_app;
RESET ROLE;
