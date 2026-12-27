-- DAT-286: Custom Connector definition, connection, execution and schedule.
SET LOCAL ROLE dados_owner;
CREATE TABLE dados.custom_connector_definitions (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  connector_id fundacao.identifier NOT NULL,
  source_name text NOT NULL CHECK (source_name ~ '^[a-z][a-z0-9_]{0,63}$'),
  display_name text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 128),
  declaration jsonb NOT NULL CHECK (jsonb_typeof(declaration)='object'),
  libraries jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(libraries)='array'),
  source text NOT NULL CHECK (octet_length(source) BETWEEN 1 AND 100000),
  source_digest text NOT NULL CHECK (source_digest ~ '^sha256:[a-f0-9]{64}$'),
  owner_subject_id fundacao.identifier NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id,workspace_id,connector_id),
  UNIQUE (tenant_id,workspace_id,source_name)
);
CREATE TABLE dados.custom_connections (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  connection_id fundacao.identifier NOT NULL,
  connector_id fundacao.identifier NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 128),
  destination jsonb CHECK (jsonb_typeof(destination)='object'),
  options jsonb NOT NULL CHECK (jsonb_typeof(options)='object'),
  secret_options jsonb NOT NULL CHECK (jsonb_typeof(secret_options)='object'),
  owner_subject_id fundacao.identifier NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id,workspace_id,connection_id),
  FOREIGN KEY (tenant_id,workspace_id,connector_id) REFERENCES dados.custom_connector_definitions
);
CREATE TABLE dados.custom_operations (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  operation_id fundacao.identifier NOT NULL,
  sequence bigint GENERATED ALWAYS AS IDENTITY,
  connection_id fundacao.identifier NOT NULL,
  connection_revision integer NOT NULL CHECK (connection_revision>0),
  kind text NOT NULL CHECK (kind IN ('list','describe','ingest')),
  request jsonb NOT NULL CHECK (jsonb_typeof(request)='object'),
  config jsonb NOT NULL CHECK (jsonb_typeof(config)='object'),
  principal jsonb NOT NULL CHECK (jsonb_typeof(principal)='object'),
  run_id fundacao.identifier NOT NULL,
  definition_digest text NOT NULL CHECK (definition_digest ~ '^sha256:[a-f0-9]{64}$'),
  source_digest text NOT NULL CHECK (source_digest ~ '^sha256:[a-f0-9]{64}$'),
  dataset_id fundacao.identifier,
  stream_key text CHECK (stream_key ~ '^sha256:[a-f0-9]{64}$'),
  report jsonb CHECK (jsonb_typeof(report)='object'),
  report_attempt_id fundacao.identifier,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id,workspace_id,operation_id),
  UNIQUE (tenant_id,workspace_id,run_id),
  FOREIGN KEY (tenant_id,workspace_id,connection_id) REFERENCES dados.custom_connections,
  CHECK ((kind='ingest')=(dataset_id IS NOT NULL AND stream_key IS NOT NULL)),
  CHECK ((report IS NULL)=(report_attempt_id IS NULL))
);
CREATE INDEX custom_operations_stream ON dados.custom_operations(tenant_id,workspace_id,stream_key,sequence DESC) WHERE stream_key IS NOT NULL;
CREATE INDEX custom_operations_target ON dados.custom_operations(tenant_id,workspace_id,(config->>'targetKey'),sequence DESC) WHERE kind='ingest';
CREATE INDEX custom_operations_discovery ON dados.custom_operations(tenant_id,workspace_id,connection_id,kind,sequence DESC) WHERE kind IN ('list','describe');
CREATE TABLE dados.custom_schedules (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  schedule_id fundacao.identifier NOT NULL,
  connection_id fundacao.identifier NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 128),
  principal jsonb NOT NULL CHECK (jsonb_typeof(principal)='object'),
  ingestion jsonb NOT NULL CHECK (jsonb_typeof(ingestion)='object'),
  cadence text NOT NULL CHECK (cadence IN ('15m','hourly','daily','weekly')),
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active','paused')),
  next_run_at timestamptz NOT NULL,
  last_operation_id fundacao.identifier,
  settled_operation_id fundacao.identifier,
  failures integer NOT NULL DEFAULT 0 CHECK (failures>=0),
  revision integer NOT NULL DEFAULT 1 CHECK (revision>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id,workspace_id,schedule_id),
  FOREIGN KEY (tenant_id,workspace_id,connection_id) REFERENCES dados.custom_connections,
  FOREIGN KEY (tenant_id,workspace_id,last_operation_id) REFERENCES dados.custom_operations
);
CREATE INDEX custom_schedules_ready ON dados.custom_schedules(tenant_id,next_run_at,schedule_id) WHERE state='active';

ALTER TABLE dados.custom_connector_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.custom_connector_definitions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.custom_connector_definitions
  USING (tenant_id=nullif(current_setting('app.tenant_id',true),''))
  WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),''));
ALTER TABLE dados.custom_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.custom_connections FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.custom_connections
  USING (tenant_id=nullif(current_setting('app.tenant_id',true),''))
  WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),''));
ALTER TABLE dados.custom_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.custom_operations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.custom_operations
  USING (tenant_id=nullif(current_setting('app.tenant_id',true),''))
  WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),''));
ALTER TABLE dados.custom_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.custom_schedules FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.custom_schedules
  USING (tenant_id=nullif(current_setting('app.tenant_id',true),''))
  WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),''));

GRANT SELECT,INSERT ON dados.custom_connector_definitions,dados.custom_connections TO datacube_app;
GRANT SELECT,INSERT ON dados.custom_operations TO datacube_app;
GRANT UPDATE (report,report_attempt_id) ON dados.custom_operations TO datacube_app;
GRANT SELECT,INSERT ON dados.custom_schedules TO datacube_app;
GRANT UPDATE (state,next_run_at,last_operation_id,settled_operation_id,failures,revision) ON dados.custom_schedules TO datacube_app;
CREATE POLICY system_scan ON dados.custom_schedules FOR SELECT TO datacube_system USING (state='active');
GRANT SELECT(tenant_id,state,next_run_at) ON dados.custom_schedules TO datacube_system;
GRANT USAGE,SELECT ON SEQUENCE dados.custom_operations_sequence_seq TO datacube_app;
RESET ROLE;
