-- Skills no schema (DAT-248, R5F, contract approved in 11/11/2026): the subject of a schema (catalogo.schema.nome) with owner and permission,
-- as in Unity Catalog. The folder (SKILL.md and support files, only text) is in dados.skill_files, a line per file of the content revision (files_revision, which only changes when the package is changed).
-- Rename schema takes the skills by generating schema; erasing schema requires force. Additive: new tables.
SET LOCAL ROLE dados_owner;

CREATE TABLE dados.skills (
  tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL, skill_id fundacao.identifier NOT NULL,
  catalog_name text NOT NULL, schema_name text NOT NULL, namespace_generation text NOT NULL,
  name text NOT NULL CHECK (name ~ '^[a-z0-9][a-z0-9_-]{0,62}$'),
  bundle_name text NOT NULL CHECK (length(bundle_name) BETWEEN 1 AND 128),
  description text NOT NULL CHECK (length(description) BETWEEN 1 AND 1024),
  comment text CHECK (comment IS NULL OR length(comment) <= 1024),
  owner_subject_id fundacao.identifier NOT NULL, owner_kind text NOT NULL CHECK (owner_kind IN ('human','service','group')),
  created_by fundacao.identifier NOT NULL, revision integer NOT NULL DEFAULT 1 CHECK (revision > 0), files_revision integer NOT NULL DEFAULT 1 CHECK (files_revision > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(), deleted_at timestamptz,
  PRIMARY KEY (tenant_id, workspace_id, skill_id)
);
CREATE UNIQUE INDEX skills_live_name ON dados.skills (tenant_id, workspace_id, catalog_name, schema_name, name) WHERE deleted_at IS NULL;

CREATE TABLE dados.skill_files (
  tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL, skill_id fundacao.identifier NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  path text NOT NULL CHECK (length(path) BETWEEN 1 AND 255),
  content text NOT NULL, bytes integer NOT NULL CHECK (bytes >= 0), sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  PRIMARY KEY (tenant_id, workspace_id, skill_id, revision, path),
  FOREIGN KEY (tenant_id, workspace_id, skill_id) REFERENCES dados.skills (tenant_id, workspace_id, skill_id)
);

ALTER TABLE dados.skills ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.skills FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.skills USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
ALTER TABLE dados.skill_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.skill_files FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.skill_files USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE ON dados.skills TO datacube_app;
GRANT SELECT, INSERT, DELETE ON dados.skill_files TO datacube_app;
RESET ROLE;
