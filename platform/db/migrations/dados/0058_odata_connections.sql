-- DAT-286: connections and operations, always isolated by tenant and workspace.
SET LOCAL ROLE dados_owner;
CREATE TABLE dados.odata_connections (
 tenant_id text NOT NULL, workspace_id text NOT NULL, connection_id text NOT NULL,
 spec jsonb NOT NULL CHECK(jsonb_typeof(spec)='object'), owner_subject_id text NOT NULL,
 revision integer NOT NULL DEFAULT 1 CHECK(revision>0), created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,workspace_id,connection_id)
);
ALTER TABLE dados.odata_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.odata_connections FORCE ROW LEVEL SECURITY;
CREATE POLICY odata_connections_tenant ON dados.odata_connections USING(tenant_id=current_setting('app.tenant_id',true)) WITH CHECK(tenant_id=current_setting('app.tenant_id',true));
GRANT SELECT,INSERT,UPDATE ON dados.odata_connections TO datacube_app;
CREATE TABLE dados.odata_operations (
 sequence bigint GENERATED ALWAYS AS IDENTITY,
 tenant_id text NOT NULL, workspace_id text NOT NULL, operation_id text NOT NULL, connection_id text NOT NULL,
 connection_revision integer NOT NULL, kind text NOT NULL CHECK(kind IN('test','ingestion')),
 request jsonb NOT NULL, principal jsonb NOT NULL, run_id text NOT NULL, definition_digest text NOT NULL,
 dataset_id text, stream_key text, prior_watermark jsonb, report jsonb, report_attempt_id text,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,workspace_id,operation_id), UNIQUE(tenant_id,workspace_id,run_id),
 FOREIGN KEY(tenant_id,workspace_id,connection_id) REFERENCES dados.odata_connections(tenant_id,workspace_id,connection_id)
);
CREATE INDEX odata_operations_stream ON dados.odata_operations(tenant_id,workspace_id,stream_key,created_at DESC);
ALTER TABLE dados.odata_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.odata_operations FORCE ROW LEVEL SECURITY;
CREATE POLICY odata_operations_tenant ON dados.odata_operations USING(tenant_id=current_setting('app.tenant_id',true)) WITH CHECK(tenant_id=current_setting('app.tenant_id',true));
GRANT SELECT,INSERT,UPDATE ON dados.odata_operations TO datacube_app;
GRANT USAGE,SELECT ON SEQUENCE dados.odata_operations_sequence_seq TO datacube_app;
RESET ROLE;

-- DAT-286: database schedule keeps the identity and configuration of the intake, without saving the password.
CREATE TABLE dados.odata_schedules (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  schedule_id fundacao.identifier NOT NULL,
  connection_id fundacao.identifier NOT NULL,
  ingestion jsonb NOT NULL CHECK (jsonb_typeof(ingestion)='object'),
  every text NOT NULL CHECK (every IN ('15m','hourly','daily','weekly')),
  principal jsonb NOT NULL CHECK (jsonb_typeof(principal)='object'),
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active','paused')),
  next_run_at timestamptz NOT NULL,
  last_operation_id fundacao.identifier,
  settled_operation_id fundacao.identifier,
  failures integer NOT NULL DEFAULT 0 CHECK (failures>=0),
  revision integer NOT NULL DEFAULT 1 CHECK (revision>=1),
  created_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id,workspace_id,schedule_id),
  FOREIGN KEY (tenant_id,workspace_id,connection_id) REFERENCES dados.odata_connections(tenant_id,workspace_id,connection_id)
);
ALTER TABLE dados.odata_schedules OWNER TO dados_owner;
ALTER TABLE dados.odata_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.odata_schedules FORCE ROW LEVEL SECURITY;
CREATE POLICY odata_schedules_tenant ON dados.odata_schedules USING (tenant_id=current_setting('app.tenant_id',true)) WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
GRANT SELECT,INSERT ON dados.odata_schedules TO datacube_app;
GRANT UPDATE(state,next_run_at,last_operation_id,settled_operation_id,failures,revision) ON dados.odata_schedules TO datacube_app;
CREATE POLICY system_scan ON dados.odata_schedules FOR SELECT TO datacube_system USING (true);
GRANT SELECT(tenant_id,state,next_run_at) ON dados.odata_schedules TO datacube_system;
CREATE INDEX odata_schedules_due ON dados.odata_schedules(tenant_id,next_run_at) WHERE state='active';
