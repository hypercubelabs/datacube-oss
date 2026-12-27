-- DAT-78: connections and operations, always isolated by tenant and workspace.
SET LOCAL ROLE dados_owner;
CREATE TABLE dados.database_connections (
 tenant_id text NOT NULL, workspace_id text NOT NULL, connection_id text NOT NULL,
 spec jsonb NOT NULL CHECK(jsonb_typeof(spec)='object'), owner_subject_id text NOT NULL,
 revision integer NOT NULL DEFAULT 1 CHECK(revision>0), created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,workspace_id,connection_id)
);
ALTER TABLE dados.database_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.database_connections FORCE ROW LEVEL SECURITY;
CREATE POLICY database_connections_tenant ON dados.database_connections USING(tenant_id=current_setting('app.tenant_id',true)) WITH CHECK(tenant_id=current_setting('app.tenant_id',true));
GRANT SELECT,INSERT,UPDATE ON dados.database_connections TO datacube_app;
CREATE TABLE dados.database_operations (
 sequence bigint GENERATED ALWAYS AS IDENTITY,
 tenant_id text NOT NULL, workspace_id text NOT NULL, operation_id text NOT NULL, connection_id text NOT NULL,
 connection_revision integer NOT NULL, kind text NOT NULL CHECK(kind IN('test','ingestion')),
 request jsonb NOT NULL, principal jsonb NOT NULL, run_id text NOT NULL, definition_digest text NOT NULL,
 dataset_id text, stream_key text, prior_watermark jsonb, report jsonb, report_attempt_id text,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,workspace_id,operation_id), UNIQUE(tenant_id,workspace_id,run_id),
 FOREIGN KEY(tenant_id,workspace_id,connection_id) REFERENCES dados.database_connections(tenant_id,workspace_id,connection_id)
);
CREATE INDEX database_operations_stream ON dados.database_operations(tenant_id,workspace_id,stream_key,created_at DESC);
ALTER TABLE dados.database_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.database_operations FORCE ROW LEVEL SECURITY;
CREATE POLICY database_operations_tenant ON dados.database_operations USING(tenant_id=current_setting('app.tenant_id',true)) WITH CHECK(tenant_id=current_setting('app.tenant_id',true));
GRANT SELECT,INSERT,UPDATE ON dados.database_operations TO datacube_app;
GRANT USAGE,SELECT ON SEQUENCE dados.database_operations_sequence_seq TO datacube_app;
RESET ROLE;
