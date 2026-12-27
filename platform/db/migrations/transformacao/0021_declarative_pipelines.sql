-- DAT-77. Definition and updates of Pipeline concept; never Catalog data tables.
SET LOCAL ROLE transformacao_owner;
CREATE TABLE transformacao.declarative_pipelines (
 tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
 pipeline_id fundacao.identifier NOT NULL, definition jsonb NOT NULL,
 revision integer NOT NULL DEFAULT 1 CHECK (revision > 0), created_by fundacao.identifier NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 deleted boolean NOT NULL DEFAULT false, datasets jsonb NOT NULL DEFAULT '{}', checkpoints jsonb NOT NULL DEFAULT '{}',
 PRIMARY KEY (tenant_id, workspace_id, pipeline_id)
);
CREATE TABLE transformacao.declarative_updates (
 tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
 update_id fundacao.identifier NOT NULL, pipeline_id fundacao.identifier NOT NULL,
 state text NOT NULL CHECK (state IN ('running','stopping','completed','failed','canceled')),
 revision integer NOT NULL DEFAULT 1 CHECK (revision > 0), definition jsonb NOT NULL, principal jsonb NOT NULL,
 full_refresh boolean NOT NULL, nodes jsonb NOT NULL, events jsonb NOT NULL DEFAULT '[]',
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), finished_at timestamptz, failure_code text,
 PRIMARY KEY (tenant_id, workspace_id, update_id),
 FOREIGN KEY (tenant_id, workspace_id, pipeline_id) REFERENCES transformacao.declarative_pipelines,
 CHECK ((state IN ('completed','failed','canceled')) = (finished_at IS NOT NULL))
);
CREATE UNIQUE INDEX declarative_one_active ON transformacao.declarative_updates (tenant_id, workspace_id, pipeline_id) WHERE state IN ('running','stopping');
ALTER TABLE transformacao.declarative_pipelines ENABLE ROW LEVEL SECURITY;
ALTER TABLE transformacao.declarative_pipelines FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON transformacao.declarative_pipelines USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
ALTER TABLE transformacao.declarative_updates ENABLE ROW LEVEL SECURITY;
ALTER TABLE transformacao.declarative_updates FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON transformacao.declarative_updates USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE ON transformacao.declarative_pipelines, transformacao.declarative_updates TO datacube_app;
GRANT USAGE ON SCHEMA transformacao TO datacube_system;
GRANT SELECT (tenant_id, workspace_id, update_id, state) ON transformacao.declarative_updates TO datacube_system;
CREATE POLICY system_scan ON transformacao.declarative_updates FOR SELECT TO datacube_system USING (true);
RESET ROLE;
