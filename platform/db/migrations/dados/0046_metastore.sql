-- Installation Metastore (DAT-248, CAT-10): one per tenant, created at first reading with admin group as owner. Local region;
-- the storage root is the installation bucket at the time of creation (nil without storage).
SET LOCAL ROLE dados_owner;

CREATE TABLE dados.metastores (
  tenant_id fundacao.identifier NOT NULL PRIMARY KEY,
  metastore_id fundacao.identifier NOT NULL,
  name text NOT NULL CHECK (name ~ '^[a-z0-9][a-z0-9_]{0,62}$'),
  region text NOT NULL DEFAULT 'local' CHECK (region = 'local'),
  storage_root text CHECK (storage_root IS NULL OR (length(storage_root) <= 1072 AND storage_root ~ '^s3://')),
  owner_kind text NOT NULL CHECK (owner_kind IN ('human','service','group')), owner_subject_id fundacao.identifier NOT NULL,
  created_by fundacao.identifier NOT NULL, revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

ALTER TABLE dados.metastores ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.metastores FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.metastores USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE ON dados.metastores TO datacube_app;
RESET ROLE;
