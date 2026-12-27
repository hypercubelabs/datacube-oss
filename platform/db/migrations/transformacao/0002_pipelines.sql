-- DAT-40: definitions and orchestration. Runs, attempts, logs and receipts continue in the Foundation.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'transformacao_owner') THEN
    CREATE ROLE transformacao_owner NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
END $$;
ALTER ROLE transformacao_owner NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
CREATE SCHEMA IF NOT EXISTS transformacao AUTHORIZATION transformacao_owner;
GRANT USAGE ON SCHEMA fundacao TO transformacao_owner;
SET LOCAL ROLE transformacao_owner;
REVOKE ALL ON SCHEMA transformacao FROM PUBLIC;
GRANT USAGE ON SCHEMA transformacao TO datacube_app;

CREATE TABLE transformacao.pipelines (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  pipeline_id fundacao.identifier NOT NULL,
  version_no integer NOT NULL CHECK (version_no > 0),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  state text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft', 'published')),
  definition jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object'),
  definition_digest text NOT NULL CHECK (definition_digest ~ '^sha256:[a-f0-9]{64}$'),
  created_by fundacao.identifier NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, pipeline_id, version_no)
);

-- A guard invocation only fixed parameters and run references of each passo/submisson.
-- The durable bond avoids republishment even after the expiration of fundacao.idempotency.
CREATE TABLE transformacao.pipeline_executions (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  execution_id fundacao.identifier NOT NULL,
  pipeline_id fundacao.identifier NOT NULL,
  version_no integer NOT NULL,
  subject_id fundacao.identifier NOT NULL,
  request jsonb NOT NULL CHECK (jsonb_typeof(request) = 'object'),
  steps jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(steps) = 'array'),
  state text NOT NULL DEFAULT 'running' CHECK (state IN ('running', 'failed', 'succeeded')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, execution_id),
  FOREIGN KEY (tenant_id, workspace_id, pipeline_id, version_no)
    REFERENCES transformacao.pipelines (tenant_id, workspace_id, pipeline_id, version_no)
);
CREATE INDEX pipeline_executions_history ON transformacao.pipeline_executions
  (tenant_id, workspace_id, pipeline_id, subject_id, created_at DESC, execution_id COLLATE "C" DESC);

CREATE FUNCTION transformacao.protect_published_pipeline() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.state = 'published' THEN
    RAISE EXCEPTION 'published pipeline is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER immutable_pipeline BEFORE UPDATE ON transformacao.pipelines
  FOR EACH ROW EXECUTE FUNCTION transformacao.protect_published_pipeline();

ALTER TABLE transformacao.pipelines ENABLE ROW LEVEL SECURITY;
ALTER TABLE transformacao.pipelines FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON transformacao.pipelines
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
ALTER TABLE transformacao.pipeline_executions ENABLE ROW LEVEL SECURITY;
ALTER TABLE transformacao.pipeline_executions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON transformacao.pipeline_executions
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT ON transformacao.pipelines, transformacao.pipeline_executions TO datacube_app;
GRANT UPDATE (revision, state, definition, definition_digest) ON transformacao.pipelines TO datacube_app;
GRANT UPDATE (steps, state, revision) ON transformacao.pipeline_executions TO datacube_app;
RESET ROLE;
