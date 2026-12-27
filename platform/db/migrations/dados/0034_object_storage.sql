-- DAT-145: Object storage (S3 compatible) connections and their operations, isolated by tenant and workspace. Additive.
SET LOCAL ROLE dados_owner;
CREATE TABLE dados.object_storage_connections (
 tenant_id text NOT NULL, workspace_id text NOT NULL, connection_id text NOT NULL,
 spec jsonb NOT NULL CHECK(jsonb_typeof(spec)='object'), owner_subject_id text NOT NULL,
 revision integer NOT NULL DEFAULT 1 CHECK(revision>0), created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,workspace_id,connection_id)
);
ALTER TABLE dados.object_storage_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.object_storage_connections FORCE ROW LEVEL SECURITY;
CREATE POLICY object_storage_connections_tenant ON dados.object_storage_connections USING(tenant_id=current_setting('app.tenant_id',true)) WITH CHECK(tenant_id=current_setting('app.tenant_id',true));
GRANT SELECT,INSERT,UPDATE ON dados.object_storage_connections TO datacube_app;
CREATE TABLE dados.object_storage_operations (
 sequence bigint GENERATED ALWAYS AS IDENTITY,
 tenant_id text NOT NULL, workspace_id text NOT NULL, operation_id text NOT NULL, connection_id text NOT NULL,
 connection_revision integer NOT NULL, kind text NOT NULL CHECK(kind IN('test','list','fetch')),
 request jsonb NOT NULL, principal jsonb NOT NULL, run_id text NOT NULL, definition_digest text NOT NULL,
 report jsonb, report_attempt_id text, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,workspace_id,operation_id), UNIQUE(tenant_id,workspace_id,run_id),
 FOREIGN KEY(tenant_id,workspace_id,connection_id) REFERENCES dados.object_storage_connections(tenant_id,workspace_id,connection_id)
);
ALTER TABLE dados.object_storage_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.object_storage_operations FORCE ROW LEVEL SECURITY;
CREATE POLICY object_storage_operations_tenant ON dados.object_storage_operations USING(tenant_id=current_setting('app.tenant_id',true)) WITH CHECK(tenant_id=current_setting('app.tenant_id',true));
GRANT SELECT,INSERT,UPDATE ON dados.object_storage_operations TO datacube_app;
GRANT USAGE,SELECT ON SEQUENCE dados.object_storage_operations_sequence_seq TO datacube_app;
RESET ROLE;
