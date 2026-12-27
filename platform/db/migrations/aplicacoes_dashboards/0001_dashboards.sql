-- DAT-60: Add-on of Application pages/views, without parallel catalog or execution.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'aplicacoes_dashboards_owner') THEN
    CREATE ROLE aplicacoes_dashboards_owner NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
END $$;
ALTER ROLE aplicacoes_dashboards_owner NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
CREATE SCHEMA aplicacoes_dashboards AUTHORIZATION aplicacoes_dashboards_owner;
GRANT USAGE ON SCHEMA fundacao, aplicacoes TO aplicacoes_dashboards_owner;
GRANT REFERENCES ON aplicacoes.applications TO aplicacoes_dashboards_owner;
SET LOCAL ROLE aplicacoes_dashboards_owner;
REVOKE ALL ON SCHEMA aplicacoes_dashboards FROM PUBLIC;
GRANT USAGE ON SCHEMA aplicacoes_dashboards TO datacube_app;
CREATE TABLE aplicacoes_dashboards.dashboard_layouts (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  app_id fundacao.identifier NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  layout jsonb NOT NULL CHECK (jsonb_typeof(layout) = 'array'),
  deleted_at timestamptz,
  PRIMARY KEY (tenant_id,workspace_id,app_id),
  FOREIGN KEY (tenant_id,workspace_id,app_id) REFERENCES aplicacoes.applications
);
CREATE TABLE aplicacoes_dashboards.dashboard_layout_versions (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  app_id fundacao.identifier NOT NULL,
  version fundacao.identifier NOT NULL CHECK (version ~ '^v[1-9][0-9]{0,8}$'),
  revision integer NOT NULL CHECK (revision > 0),
  layout jsonb NOT NULL CHECK (jsonb_typeof(layout) = 'array'),
  PRIMARY KEY (tenant_id,workspace_id,app_id,version),
  FOREIGN KEY (tenant_id,workspace_id,app_id) REFERENCES aplicacoes_dashboards.dashboard_layouts
);
CREATE FUNCTION aplicacoes_dashboards.immutable_layout() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'published dashboard layout is immutable' USING ERRCODE = '23514';
END $$;
CREATE TRIGGER immutable_dashboard_layout BEFORE UPDATE OR DELETE ON aplicacoes_dashboards.dashboard_layout_versions
  FOR EACH ROW EXECUTE FUNCTION aplicacoes_dashboards.immutable_layout();
ALTER TABLE aplicacoes_dashboards.dashboard_layouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE aplicacoes_dashboards.dashboard_layouts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON aplicacoes_dashboards.dashboard_layouts
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
ALTER TABLE aplicacoes_dashboards.dashboard_layout_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE aplicacoes_dashboards.dashboard_layout_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON aplicacoes_dashboards.dashboard_layout_versions
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT ON aplicacoes_dashboards.dashboard_layouts, aplicacoes_dashboards.dashboard_layout_versions TO datacube_app;
GRANT UPDATE (revision,layout,deleted_at) ON aplicacoes_dashboards.dashboard_layouts TO datacube_app;
RESET ROLE;
