-- Catalog credentials and external locations (DAT-248: CAT-01, CAT-03, CAT-09). Metastore objects by workspace, with owner.
-- The secret key of an access key credentials is in the vault (fundacao.secrets); here only the reference. Additive: new tables.
SET LOCAL ROLE dados_owner;

CREATE TABLE dados.storage_credentials (
  tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL, credential_id fundacao.identifier NOT NULL,
  name text NOT NULL CHECK (name ~ '^[a-z0-9][a-z0-9_]{0,62}$'),
  purpose text NOT NULL CHECK (purpose IN ('storage','service')),
  credential_type text NOT NULL CHECK (credential_type IN ('aws_iam_role','access_key')),
  role_arn text CHECK (role_arn IS NULL OR length(role_arn) <= 600),
  access_key_id text CHECK (access_key_id IS NULL OR length(access_key_id) <= 128),
  secret_ref jsonb,
  comment text CHECK (comment IS NULL OR length(comment) <= 1024),
  read_only boolean NOT NULL DEFAULT false,
  owner_subject_id fundacao.identifier NOT NULL, owner_kind text NOT NULL CHECK (owner_kind IN ('human','service','group')),
  created_by fundacao.identifier NOT NULL, revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(), deleted_at timestamptz,
  PRIMARY KEY (tenant_id, workspace_id, credential_id),
  CHECK ((credential_type = 'aws_iam_role') = (role_arn IS NOT NULL)),
  CHECK ((credential_type = 'access_key') = (access_key_id IS NOT NULL AND secret_ref IS NOT NULL))
);
CREATE UNIQUE INDEX storage_credentials_live_name ON dados.storage_credentials (tenant_id, workspace_id, name) WHERE deleted_at IS NULL;

CREATE TABLE dados.external_locations (
  tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL, location_id fundacao.identifier NOT NULL,
  name text NOT NULL CHECK (name ~ '^[a-z0-9][a-z0-9_]{0,62}$'),
  url text NOT NULL CHECK (length(url) <= 1072 AND url ~ '^s3://[a-z0-9][a-z0-9.-]{1,61}[a-z0-9](/[^[:space:]]*)?$'),
  credential_id fundacao.identifier NOT NULL,
  comment text CHECK (comment IS NULL OR length(comment) <= 1024),
  read_only boolean NOT NULL DEFAULT false,
  owner_subject_id fundacao.identifier NOT NULL, owner_kind text NOT NULL CHECK (owner_kind IN ('human','service','group')),
  created_by fundacao.identifier NOT NULL, revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(), deleted_at timestamptz,
  PRIMARY KEY (tenant_id, workspace_id, location_id),
  FOREIGN KEY (tenant_id, workspace_id, credential_id) REFERENCES dados.storage_credentials (tenant_id, workspace_id, credential_id)
);
CREATE UNIQUE INDEX external_locations_live_name ON dados.external_locations (tenant_id, workspace_id, name) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX external_locations_live_url ON dados.external_locations (tenant_id, workspace_id, url) WHERE deleted_at IS NULL;

ALTER TABLE dados.storage_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.storage_credentials FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.storage_credentials USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE ON dados.storage_credentials TO datacube_app;

ALTER TABLE dados.external_locations ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.external_locations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.external_locations USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE ON dados.external_locations TO datacube_app;
RESET ROLE;
