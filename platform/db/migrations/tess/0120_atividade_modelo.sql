-- DAT-248 (MLX-11): Activity log of the registered model and version. Save only events that the record tables cannot remember (alias,
-- tags and description of the version, change of owner, model editing, deployment job, serving, trash). The creation of the model and the
-- version record does not enter here: the log reads created_at and created_by of the tables themselves, without duplicate. No tag content,
-- description or artifact: only who made, when, which alias, which version and old and new owner.
SET LOCAL ROLE tess_owner;
CREATE TABLE tess.registered_model_events (
 tenant_id fundacao.identifier NOT NULL,workspace_id fundacao.identifier NOT NULL,model_id fundacao.identifier NOT NULL,
 event_id bigint GENERATED ALWAYS AS IDENTITY,
 version_no integer CHECK(version_no IS NULL OR version_no>0),
 kind text NOT NULL CHECK(kind IN('model_updated','alias_set','alias_removed','version_tags','version_description','owner_changed','deployment_job','serving_changed','trashed','restored')),
 actor fundacao.identifier NOT NULL,
 occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 detail jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(detail)='object' AND pg_column_size(detail)<=2048),
 PRIMARY KEY(tenant_id,workspace_id,model_id,event_id),
 FOREIGN KEY(tenant_id,workspace_id,model_id) REFERENCES tess.registered_models(tenant_id,workspace_id,model_id),
 FOREIGN KEY(tenant_id,workspace_id,model_id,version_no) REFERENCES tess.registered_model_versions(tenant_id,workspace_id,model_id,version_no)
);
CREATE INDEX registered_model_events_recent ON tess.registered_model_events(tenant_id,workspace_id,model_id,occurred_at DESC,event_id DESC);
ALTER TABLE tess.registered_model_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.registered_model_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.registered_model_events USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT ON tess.registered_model_events TO datacube_app;
RESET ROLE;
