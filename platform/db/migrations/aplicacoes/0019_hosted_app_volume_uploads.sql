-- Save the association and next physical key before starting effects on S3.
-- Stay accessible to the Reconciliator after stopping or deleting the App.
SET LOCAL ROLE aplicacoes_owner;
ALTER TABLE aplicacoes.hosted_app_resources
 DROP CONSTRAINT hosted_app_resources_target_check,
 ADD CONSTRAINT hosted_app_resources_target_check CHECK (
   (kind='sql_warehouse' AND pool_id IS NOT NULL AND permission IN('use','manage')
    AND dataset_id IS NULL AND catalog_name IS NULL AND schema_name IS NULL AND table_name IS NULL
    AND secret_scope_id IS NULL AND secret_key_id IS NULL AND volume_id IS NULL AND volume_name IS NULL)
   OR (kind='uc_table' AND pool_id IS NULL AND permission='select' AND dataset_id IS NOT NULL
    AND catalog_name IS NOT NULL AND schema_name IS NOT NULL AND table_name IS NOT NULL
    AND secret_scope_id IS NULL AND secret_key_id IS NULL AND volume_id IS NULL AND volume_name IS NULL)
   OR (kind='secret' AND permission='read' AND secret_scope_id IS NOT NULL AND secret_key_id IS NOT NULL
    AND pool_id IS NULL AND dataset_id IS NULL AND catalog_name IS NULL AND schema_name IS NULL AND table_name IS NULL
    AND volume_id IS NULL AND volume_name IS NULL)
   OR (kind='uc_volume' AND permission IN('read','read_write') AND volume_id IS NOT NULL AND volume_name IS NOT NULL
    AND catalog_name IS NOT NULL AND schema_name IS NOT NULL AND table_name IS NULL
    AND pool_id IS NULL AND dataset_id IS NULL AND secret_scope_id IS NULL AND secret_key_id IS NULL)
 );
CREATE TABLE aplicacoes.hosted_app_volume_uploads (
 tenant_id fundacao.identifier NOT NULL,
 workspace_id fundacao.identifier NOT NULL,
 app_id uuid NOT NULL,
 deployment_id uuid NOT NULL,
 generation integer NOT NULL CHECK (generation>0),
 alias text NOT NULL CHECK (alias ~ '^[a-z][a-z0-9-]{0,62}$'),
 subject_id fundacao.identifier NOT NULL CHECK (subject_id='app-'||app_id::text),
 volume_id fundacao.identifier NOT NULL,
 upload_id fundacao.identifier NOT NULL,
 request_key uuid NOT NULL,
 request_digest text NOT NULL CHECK (request_digest ~ '^sha256:[a-f0-9]{64}$'),
 size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 0 AND 16777216),
 upload_revision integer NOT NULL CHECK (upload_revision>0),
 part_hashes text[] NOT NULL DEFAULT '{}' CHECK (cardinality(part_hashes)<=16),
 coordinator uuid NOT NULL,
 deadline timestamptz NOT NULL,
 heartbeat_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 state text NOT NULL DEFAULT 'open' CHECK (state IN ('open','cleanup','completed')),
 completed_entry jsonb,
 attempt_id uuid,
 attempt_part integer CHECK (attempt_part BETWEEN 1 AND 16),
 attempt_until timestamptz,
 CHECK ((attempt_id IS NULL AND attempt_part IS NULL AND attempt_until IS NULL) OR
        (attempt_id IS NOT NULL AND attempt_until IS NOT NULL)),
 CHECK (state<>'completed' OR (completed_entry IS NOT NULL AND attempt_id IS NULL)),
 PRIMARY KEY (tenant_id,workspace_id,upload_id),
 UNIQUE (tenant_id,workspace_id,app_id,request_key)
);
CREATE UNIQUE INDEX hosted_app_volume_upload_active ON aplicacoes.hosted_app_volume_uploads(tenant_id,workspace_id,app_id)
 WHERE state<>'completed';
ALTER TABLE aplicacoes.hosted_app_volume_uploads ENABLE ROW LEVEL SECURITY;
ALTER TABLE aplicacoes.hosted_app_volume_uploads FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON aplicacoes.hosted_app_volume_uploads
 USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT,UPDATE,DELETE ON aplicacoes.hosted_app_volume_uploads TO datacube_app;
CREATE POLICY system_scan ON aplicacoes.hosted_app_volume_uploads FOR SELECT TO datacube_system USING (true);
GRANT SELECT (tenant_id) ON aplicacoes.hosted_app_volume_uploads TO datacube_system;
RESET ROLE;
