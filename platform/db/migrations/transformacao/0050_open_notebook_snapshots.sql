-- Shared static content belongs to Notebooks; exits, executions and private runtime are not copied.
SET LOCAL ROLE transformacao_owner;
CREATE TABLE transformacao.open_notebook_snapshots (
 tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
 snapshot_id fundacao.identifier NOT NULL, share_id fundacao.identifier NOT NULL,
 alias text NOT NULL CHECK(alias ~ '^[a-z0-9][a-z0-9_-]{0,62}$'),
 notebook_id fundacao.identifier NOT NULL, source_version text NOT NULL CHECK(source_version ~ '^v[1-9][0-9]{0,8}$'),
 source_digest text NOT NULL CHECK(source_digest ~ '^sha256:[a-f0-9]{64}$'),
 content_digest text NOT NULL CHECK(content_digest ~ '^sha256:[a-f0-9]{64}$'),
 document jsonb NOT NULL CHECK(jsonb_typeof(document)='object' AND document ?& ARRAY['language','cells']
  AND document - ARRAY['language','cells']::text[] = '{}'::jsonb AND octet_length(document::text)<=524288),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,workspace_id,snapshot_id),
 UNIQUE(tenant_id,workspace_id,share_id,alias),
 FOREIGN KEY(tenant_id,workspace_id,notebook_id) REFERENCES transformacao.notebooks
);
ALTER TABLE transformacao.open_notebook_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE transformacao.open_notebook_snapshots FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON transformacao.open_notebook_snapshots
 USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT ON transformacao.open_notebook_snapshots TO datacube_app;
RESET ROLE;
