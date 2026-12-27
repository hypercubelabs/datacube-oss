-- DAT-45: Application documents; widget data belongs to your owners.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'aplicacoes_owner') THEN
    CREATE ROLE aplicacoes_owner NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
END $$;
ALTER ROLE aplicacoes_owner NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
CREATE SCHEMA aplicacoes AUTHORIZATION aplicacoes_owner;
GRANT USAGE ON SCHEMA fundacao TO aplicacoes_owner;
SET LOCAL ROLE aplicacoes_owner;
REVOKE ALL ON SCHEMA aplicacoes FROM PUBLIC;
GRANT USAGE ON SCHEMA aplicacoes TO datacube_app;

CREATE TABLE aplicacoes.applications (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  app_id fundacao.identifier NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  draft jsonb NOT NULL CHECK (jsonb_typeof(draft) = 'object'),
  published_version integer NOT NULL DEFAULT 0 CHECK (published_version >= 0),
  PRIMARY KEY (tenant_id, workspace_id, app_id)
);
CREATE TABLE aplicacoes.application_versions (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  app_id fundacao.identifier NOT NULL,
  version_no integer NOT NULL CHECK (version_no > 0),
  document jsonb NOT NULL CHECK (jsonb_typeof(document) = 'object'),
  published_by fundacao.identifier NOT NULL,
  published_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, app_id, version_no),
  FOREIGN KEY (tenant_id, workspace_id, app_id) REFERENCES aplicacoes.applications
);
CREATE TABLE aplicacoes.widget_runs (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  app_id fundacao.identifier NOT NULL,
  version fundacao.identifier NOT NULL,
  document_digest text NOT NULL CHECK (document_digest ~ '^sha256:[a-f0-9]{64}$'),
  widget_id fundacao.identifier NOT NULL,
  subject_id fundacao.identifier NOT NULL,
  run_id fundacao.identifier NOT NULL,
  query_ref jsonb NOT NULL CHECK (jsonb_typeof(query_ref) = 'object'),
  PRIMARY KEY (tenant_id, workspace_id, app_id, version, document_digest, widget_id, subject_id, run_id),
  FOREIGN KEY (tenant_id, workspace_id, app_id) REFERENCES aplicacoes.applications
);

CREATE FUNCTION aplicacoes.immutable_document() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'published application and widget run binding are immutable' USING ERRCODE = '23514';
END $$;
CREATE TRIGGER immutable_version BEFORE UPDATE OR DELETE ON aplicacoes.application_versions
  FOR EACH ROW EXECUTE FUNCTION aplicacoes.immutable_document();
CREATE TRIGGER immutable_run BEFORE UPDATE OR DELETE ON aplicacoes.widget_runs
  FOR EACH ROW EXECUTE FUNCTION aplicacoes.immutable_document();

ALTER TABLE aplicacoes.applications ENABLE ROW LEVEL SECURITY;
ALTER TABLE aplicacoes.applications FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON aplicacoes.applications
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
ALTER TABLE aplicacoes.application_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE aplicacoes.application_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON aplicacoes.application_versions
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
ALTER TABLE aplicacoes.widget_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE aplicacoes.widget_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON aplicacoes.widget_runs
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT ON aplicacoes.applications, aplicacoes.application_versions, aplicacoes.widget_runs TO datacube_app;
GRANT UPDATE (revision, draft, published_version) ON aplicacoes.applications TO datacube_app;
RESET ROLE;
