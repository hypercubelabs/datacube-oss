-- DAT-286: database schedule keeps the identity and configuration of the intake, without saving the password.
CREATE TABLE dados.database_schedules (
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
  FOREIGN KEY (tenant_id,workspace_id,connection_id) REFERENCES dados.database_connections(tenant_id,workspace_id,connection_id)
);
ALTER TABLE dados.database_schedules OWNER TO dados_owner;
ALTER TABLE dados.database_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.database_schedules FORCE ROW LEVEL SECURITY;
CREATE POLICY database_schedules_tenant ON dados.database_schedules USING (tenant_id=current_setting('app.tenant_id',true)) WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
GRANT SELECT,INSERT ON dados.database_schedules TO datacube_app;
GRANT UPDATE(state,next_run_at,last_operation_id,settled_operation_id,failures,revision) ON dados.database_schedules TO datacube_app;
CREATE POLICY system_scan ON dados.database_schedules FOR SELECT TO datacube_system USING (true);
GRANT SELECT(tenant_id,state,next_run_at) ON dados.database_schedules TO datacube_system;
CREATE INDEX database_schedules_due ON dados.database_schedules(tenant_id,next_run_at) WHERE state='active';
