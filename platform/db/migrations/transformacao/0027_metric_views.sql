-- transformacao/0027: semantic versioned metric views (DAT-91).
-- The definition is immutable by published review. The main line keeps the editable
-- draft and its revision of CAS; data is never materialized here.

SET LOCAL ROLE transformacao_owner;

CREATE TABLE transformacao.metric_views (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  metric_id fundacao.identifier NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 256),
  definition jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object'),
  revision integer NOT NULL CHECK (revision BETWEEN 1 AND 2147483647),
  published_version integer NULL CHECK (published_version BETWEEN 1 AND 2147483647),
  state text NOT NULL CHECK (state IN ('draft','published','retired')),
  owner_subject_id fundacao.identifier NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, metric_id)
);

CREATE TABLE transformacao.metric_view_versions (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  metric_id fundacao.identifier NOT NULL,
  version_no integer NOT NULL CHECK (version_no BETWEEN 1 AND 2147483647),
  definition jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object'),
  published_by fundacao.identifier NOT NULL,
  published_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, metric_id, version_no),
  FOREIGN KEY (tenant_id, workspace_id, metric_id) REFERENCES transformacao.metric_views(tenant_id, workspace_id, metric_id)
);

ALTER TABLE transformacao.metric_views ENABLE ROW LEVEL SECURITY;
ALTER TABLE transformacao.metric_views FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON transformacao.metric_views
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

ALTER TABLE transformacao.metric_view_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE transformacao.metric_view_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON transformacao.metric_view_versions
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

GRANT SELECT, INSERT, UPDATE ON transformacao.metric_views TO datacube_app;
GRANT SELECT, INSERT ON transformacao.metric_view_versions TO datacube_app;
RESET ROLE;
