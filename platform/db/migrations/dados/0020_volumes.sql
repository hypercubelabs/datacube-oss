-- dados/0020: volumes (DAT-75). Logical metadata and receipts; bytes stay in SeaweedFS/S3.
SET LOCAL ROLE dados_owner;

CREATE TABLE dados.volumes (
  tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
  volume_id fundacao.identifier NOT NULL, catalog_name text NOT NULL, schema_name text NOT NULL,
  name text NOT NULL CHECK (name ~ '^[a-z0-9][a-z0-9_]{0,62}$'), comment text CHECK (comment IS NULL OR length(comment) <= 1000),
  owner_subject_id fundacao.identifier NOT NULL, owner_kind text NOT NULL CHECK(owner_kind IN ('human','service')), deleted_at timestamptz, revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, volume_id),
  FOREIGN KEY (tenant_id, workspace_id, catalog_name, schema_name) REFERENCES dados.schemas (tenant_id, workspace_id, catalog_name, schema_name)
);
CREATE TABLE dados.volume_entries (
  tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL, volume_id fundacao.identifier NOT NULL,
  path text NOT NULL CHECK (length(path) BETWEEN 1 AND 1024 AND path !~ '(^|/)\.{1,2}(/|$)' AND path !~ '//' AND position(chr(92) in path)=0 AND path !~ '[[:cntrl:]%]' AND path !~ '^/' AND path !~ '/$'),
  entry_kind text NOT NULL CHECK (entry_kind IN ('file','directory')), object_key text CHECK (object_key IS NULL OR length(object_key) <= 1024),
  size_bytes bigint CHECK (size_bytes IS NULL OR size_bytes >= 0), content_type text, sha256 text CHECK (sha256 IS NULL OR sha256 ~ '^[a-f0-9]{64}$'),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0), created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, volume_id, path), FOREIGN KEY (tenant_id, workspace_id, volume_id) REFERENCES dados.volumes (tenant_id, workspace_id, volume_id),
  CHECK ((entry_kind='directory') = (object_key IS NULL)), CHECK ((entry_kind='directory') = (size_bytes IS NULL))
);
CREATE TABLE dados.volume_uploads (
  tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL, upload_id fundacao.identifier NOT NULL, volume_id fundacao.identifier NOT NULL,
  path text NOT NULL CHECK (length(path) BETWEEN 1 AND 1024 AND path !~ '(^|/)\.{1,2}(/|$)' AND path !~ '//' AND position(chr(92) in path)=0 AND path !~ '[[:cntrl:]%]' AND path !~ '^/' AND path !~ '/$'), size_bytes bigint NOT NULL CHECK (size_bytes BETWEEN 0 AND 16777216), content_type text,
  state text NOT NULL CHECK (state IN ('open','completed','aborted','expired')), revision integer NOT NULL DEFAULT 1 CHECK (revision > 0), created_by fundacao.identifier NOT NULL, created_kind text NOT NULL CHECK(created_kind IN ('human','service')), volume_revision integer NOT NULL CHECK(volume_revision>0),
  expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(), completed_at timestamptz,
  PRIMARY KEY (tenant_id, workspace_id, upload_id), FOREIGN KEY (tenant_id, workspace_id, volume_id) REFERENCES dados.volumes (tenant_id, workspace_id, volume_id)
);
CREATE TABLE dados.volume_upload_parts (
  tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL, upload_id fundacao.identifier NOT NULL, part_number integer NOT NULL CHECK (part_number BETWEEN 1 AND 16),
  object_key text NOT NULL CHECK (length(object_key) <= 1024), size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 0 AND 1048576), sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'), created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, upload_id, part_number), FOREIGN KEY (tenant_id, workspace_id, upload_id) REFERENCES dados.volume_uploads (tenant_id, workspace_id, upload_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX volumes_live_name ON dados.volumes(tenant_id,workspace_id,catalog_name,schema_name,name) WHERE deleted_at IS NULL;
CREATE INDEX volume_entries_prefix ON dados.volume_entries (tenant_id, workspace_id, volume_id, path);
CREATE INDEX volume_uploads_expiry ON dados.volume_uploads (tenant_id, workspace_id, expires_at) WHERE state='open';
CREATE TABLE dados.volume_cleanup (
  tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL, volume_id fundacao.identifier NOT NULL,
  object_key text NOT NULL CHECK(length(object_key)<=1024), created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(tenant_id,workspace_id,object_key),
  FOREIGN KEY(tenant_id,workspace_id,volume_id) REFERENCES dados.volumes(tenant_id,workspace_id,volume_id)
);
ALTER TABLE dados.volumes ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.volumes FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.volumes USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE, DELETE ON dados.volumes TO datacube_app;

ALTER TABLE dados.volume_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.volume_entries FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.volume_entries USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE, DELETE ON dados.volume_entries TO datacube_app;

ALTER TABLE dados.volume_uploads ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.volume_uploads FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.volume_uploads USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE, DELETE ON dados.volume_uploads TO datacube_app;

ALTER TABLE dados.volume_upload_parts ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.volume_upload_parts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.volume_upload_parts USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE, DELETE ON dados.volume_upload_parts TO datacube_app;

ALTER TABLE dados.volume_cleanup ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.volume_cleanup FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.volume_cleanup USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE, DELETE ON dados.volume_cleanup TO datacube_app;
RESET ROLE;
