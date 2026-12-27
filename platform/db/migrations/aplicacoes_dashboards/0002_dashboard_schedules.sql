-- DAT-71: a published dashboard agenda; execution always revalidates identity.
SET LOCAL ROLE aplicacoes_dashboards_owner;
ALTER TABLE aplicacoes_dashboards.dashboard_layouts DROP CONSTRAINT dashboard_layouts_layout_check;
ALTER TABLE aplicacoes_dashboards.dashboard_layouts ADD CONSTRAINT dashboard_layouts_layout_check CHECK (jsonb_typeof(layout) IN ('array','object'));
ALTER TABLE aplicacoes_dashboards.dashboard_layout_versions DROP CONSTRAINT dashboard_layout_versions_layout_check;
ALTER TABLE aplicacoes_dashboards.dashboard_layout_versions ADD CONSTRAINT dashboard_layout_versions_layout_check CHECK (jsonb_typeof(layout) IN ('array','object'));
CREATE TABLE aplicacoes_dashboards.dashboard_schedules (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  app_id fundacao.identifier NOT NULL,
  owner_subject_id fundacao.identifier NOT NULL,
  owner_kind text NOT NULL CHECK (owner_kind IN ('human','service')),
  owner_purpose text NOT NULL,
  cron text NOT NULL CHECK (length(cron) BETWEEN 1 AND 128),
  state text NOT NULL CHECK (state IN ('active','paused')),
  published_version integer NOT NULL CHECK (published_version > 0),
  published_revision integer NOT NULL CHECK (published_revision > 0),
  revision integer NOT NULL CHECK (revision > 0),
  next_run_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id,workspace_id,app_id),
  FOREIGN KEY (tenant_id,workspace_id,app_id) REFERENCES aplicacoes_dashboards.dashboard_layouts
);
ALTER TABLE aplicacoes_dashboards.dashboard_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE aplicacoes_dashboards.dashboard_schedules FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON aplicacoes_dashboards.dashboard_schedules
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, DELETE ON aplicacoes_dashboards.dashboard_schedules TO datacube_app;
GRANT UPDATE (owner_subject_id,owner_kind,owner_purpose,cron,state,published_version,published_revision,revision,next_run_at) ON aplicacoes_dashboards.dashboard_schedules TO datacube_app;
GRANT USAGE ON SCHEMA aplicacoes_dashboards TO datacube_system;
CREATE POLICY system_scan ON aplicacoes_dashboards.dashboard_schedules FOR SELECT TO datacube_system USING (true);
GRANT SELECT (tenant_id,state,next_run_at) ON aplicacoes_dashboards.dashboard_schedules TO datacube_system;
RESET ROLE;
