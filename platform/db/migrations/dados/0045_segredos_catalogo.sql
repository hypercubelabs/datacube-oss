-- Catalog Secrets (DAT-248, CAT-02): object of a schema (catalogo.schema.nome) with owner and permission. The value stays in the vault
-- (fundacao.secrets); here only the reference. Rename the schema updates the names by the generation of schema; delete the schema requires force.
-- Additive: new table.
SET LOCAL ROLE dados_owner;

CREATE TABLE dados.catalog_secrets (
  tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL, secret_id fundacao.identifier NOT NULL,
  catalog_name text NOT NULL, schema_name text NOT NULL, namespace_generation text NOT NULL,
  name text NOT NULL CHECK (name ~ '^[a-z0-9][a-z0-9_]{0,62}$'),
  secret_ref jsonb NOT NULL,
  comment text CHECK (comment IS NULL OR length(comment) <= 1024),
  owner_subject_id fundacao.identifier NOT NULL, owner_kind text NOT NULL CHECK (owner_kind IN ('human','service','group')),
  created_by fundacao.identifier NOT NULL, revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(), deleted_at timestamptz,
  PRIMARY KEY (tenant_id, workspace_id, secret_id)
);
CREATE UNIQUE INDEX catalog_secrets_live_name ON dados.catalog_secrets (tenant_id, workspace_id, catalog_name, schema_name, name) WHERE deleted_at IS NULL;

ALTER TABLE dados.catalog_secrets ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.catalog_secrets FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.catalog_secrets USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE ON dados.catalog_secrets TO datacube_app;
RESET ROLE;
