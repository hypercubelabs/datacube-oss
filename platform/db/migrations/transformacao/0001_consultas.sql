-- transformacao/0001: SQL query saved and versioned (DAT-39, A12 minimum).
-- Own schema and own owner (transformacao_owner: NOLOGIN, without BYPASSRLS), as commands ADR-20. Every table has ENABLE + FORCE ROW LEVEL SECURITY and
-- policy by app.tenant_id. The table is canonical_storage of the sql-query concept (SavedQuery):
--   transformacao.queries one line IMMUTABLE per query version (the application only makes INSERT and SELECT); the current is the largest version_no
-- The executable text is also published, by the Foundation's own code (registerArtifact), as an artifact `query` addressed by the digest: this is what run
-- references and what the dispatcher reads. This table keeps the authorship record (text, declared datasets, parameter contract, who and when) and the
-- Digest of this artifact. No line here decides access: run through the `execute` policy of run and read each entry by the `read` policy of dataset.
-- This migration runs like the migrating role (superuser), such as fundacao/0001.

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'transformacao_owner') THEN
    CREATE ROLE transformacao_owner NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
END $$;
ALTER ROLE transformacao_owner NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;

CREATE SCHEMA transformacao AUTHORIZATION transformacao_owner;
-- The schema Transformation owner uses the fundacao.identifier domain (only USAGE in schema; no Foundation table).
GRANT USAGE ON SCHEMA fundacao TO transformacao_owner;

SET LOCAL ROLE transformacao_owner;

REVOKE ALL ON SCHEMA transformacao FROM PUBLIC;
GRANT USAGE ON SCHEMA transformacao TO datacube_app;

CREATE TABLE transformacao.queries (
  tenant_id       fundacao.identifier NOT NULL,
  workspace_id    fundacao.identifier NOT NULL,
  query_id        fundacao.identifier NOT NULL,
  version_no      integer NOT NULL CHECK (version_no BETWEEN 1 AND 2147483647),
  sql_text        text NOT NULL CHECK (length(sql_text) BETWEEN 1 AND 100000),
  dialect         fundacao.identifier NOT NULL,
  parameters      jsonb NOT NULL CHECK (jsonb_typeof(parameters) = 'object'),
  datasets        jsonb NOT NULL CHECK (jsonb_typeof(datasets) = 'array' AND jsonb_array_length(datasets) BETWEEN 1 AND 1000),
  state           text NOT NULL CHECK (state IN ('draft', 'published', 'retired')),
  artifact_digest text NOT NULL CHECK (artifact_digest ~ '^sha256:[a-f0-9]{64}$'),
  created_by      fundacao.identifier NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, query_id, version_no)
);

ALTER TABLE transformacao.queries ENABLE ROW LEVEL SECURITY;
ALTER TABLE transformacao.queries FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON transformacao.queries
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

-- Minimum privileges: the published version is immutable (INSERT and SELECT). Nothing is deleted: the deletion is from the exclusion task.
GRANT SELECT, INSERT ON transformacao.queries TO datacube_app;

RESET ROLE;
