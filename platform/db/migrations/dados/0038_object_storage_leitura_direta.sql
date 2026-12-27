-- DAT-147: Direct reading of Object storage on the server (various files, prefix, JSON) and schedule. Addition: two new tables, new columns in dados.imports
-- (all annulable) and two CHECK restrictions that only gain values (json format; (a) enumerate and pull operations).
SET LOCAL ROLE dados_owner;

-- A read of the bucket files: the plan (one item per file, size, ETag and progress), the state, the joint refusal and the release of the loads.
CREATE TABLE dados.object_storage_ingestions (
 tenant_id text NOT NULL, workspace_id text NOT NULL, ingestion_id text NOT NULL,
 connection_id text NOT NULL, connection_revision integer NOT NULL, connector_id text NOT NULL,
 principal jsonb NOT NULL CHECK(jsonb_typeof(principal)='object'),
 source jsonb NOT NULL CHECK(jsonb_typeof(source)='object'),
 schedule_id text,
 state text NOT NULL CHECK(state IN('reading','checking','publishing','done','refused','failed')),
 plan jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(plan)='array'),
 refusal jsonb CHECK(refusal IS NULL OR jsonb_typeof(refusal)='object'),
 released boolean NOT NULL DEFAULT false,
 revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 swept_at timestamptz,
 PRIMARY KEY(tenant_id,workspace_id,ingestion_id),
 FOREIGN KEY(tenant_id,workspace_id,connection_id) REFERENCES dados.object_storage_connections(tenant_id,workspace_id,connection_id)
);
ALTER TABLE dados.object_storage_ingestions ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.object_storage_ingestions FORCE ROW LEVEL SECURITY;
CREATE POLICY object_storage_ingestions_tenant ON dados.object_storage_ingestions USING(tenant_id=current_setting('app.tenant_id',true)) WITH CHECK(tenant_id=current_setting('app.tenant_id',true));
GRANT SELECT,INSERT ON dados.object_storage_ingestions TO datacube_app;
GRANT UPDATE(state,source,plan,refusal,released,revision,updated_at,swept_at) ON dados.object_storage_ingestions TO datacube_app;
CREATE INDEX object_storage_ingestions_open ON dados.object_storage_ingestions(tenant_id,workspace_id,state) WHERE state IN('reading','checking','publishing');

-- Schedule: reread a prefix from time to time and ingest only what is new (ETag or key not yet seen in this connector).
CREATE TABLE dados.object_storage_schedules (
 tenant_id text NOT NULL, workspace_id text NOT NULL, schedule_id text NOT NULL,
 connection_id text NOT NULL, connector_id text NOT NULL, prefix text NOT NULL DEFAULT '' CHECK(length(prefix)<=1024),
 every text NOT NULL CHECK(every IN('15m','hourly','daily','weekly')),
 principal jsonb NOT NULL CHECK(jsonb_typeof(principal)='object'),
 state text NOT NULL CHECK(state IN('active','paused')),
 next_run_at timestamptz NOT NULL, last_run_at timestamptz, last_ingestion_id text,
 failures integer NOT NULL DEFAULT 0 CHECK(failures>=0),
 revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,workspace_id,schedule_id),
 FOREIGN KEY(tenant_id,workspace_id,connection_id) REFERENCES dados.object_storage_connections(tenant_id,workspace_id,connection_id)
);
ALTER TABLE dados.object_storage_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.object_storage_schedules FORCE ROW LEVEL SECURITY;
CREATE POLICY object_storage_schedules_tenant ON dados.object_storage_schedules USING(tenant_id=current_setting('app.tenant_id',true)) WITH CHECK(tenant_id=current_setting('app.tenant_id',true));
GRANT SELECT,INSERT ON dados.object_storage_schedules TO datacube_app;
GRANT UPDATE(state,next_run_at,last_run_at,last_ingestion_id,failures,revision) ON dados.object_storage_schedules TO datacube_app;
-- Global agenda discovery (such as alerts): only tenant, status and maturity; connection, prefix and main are not displayed.
CREATE POLICY system_scan ON dados.object_storage_schedules FOR SELECT TO datacube_system USING(true);
GRANT SELECT(tenant_id,state,next_run_at) ON dados.object_storage_schedules TO datacube_system;

-- The source file of each upload (key, ETag) and the reading to which it belongs: the "watermark" of the schedule leaves here (sends that did not fail).
ALTER TABLE dados.imports ADD COLUMN batch_id text;
ALTER TABLE dados.imports ADD COLUMN source_key text CHECK(source_key IS NULL OR length(source_key) BETWEEN 1 AND 1024);
ALTER TABLE dados.imports ADD COLUMN source_etag text CHECK(source_etag IS NULL OR length(source_etag) BETWEEN 1 AND 128);
ALTER TABLE dados.imports ADD CONSTRAINT imports_batch_fk FOREIGN KEY(tenant_id,workspace_id,batch_id) REFERENCES dados.object_storage_ingestions(tenant_id,workspace_id,ingestion_id);
CREATE INDEX imports_by_batch ON dados.imports(tenant_id,workspace_id,batch_id) WHERE batch_id IS NOT NULL;
CREATE INDEX imports_by_source ON dados.imports(tenant_id,workspace_id,connector_id,source_key) WHERE source_key IS NOT NULL;
ALTER TABLE dados.imports DROP CONSTRAINT imports_file_format_check;
ALTER TABLE dados.imports ADD CONSTRAINT imports_file_format_check CHECK(file_format IN('csv','json','parquet'));

ALTER TABLE dados.object_storage_operations DROP CONSTRAINT object_storage_operations_kind_check;
ALTER TABLE dados.object_storage_operations ADD CONSTRAINT object_storage_operations_kind_check CHECK(kind IN('test','list','fetch','enumerate','pull'));

RESET ROLE;
