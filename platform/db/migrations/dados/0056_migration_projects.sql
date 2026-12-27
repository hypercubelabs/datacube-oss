-- DAT-287: projects and SQL sources persisted in the data owner. SQL is restricted to the project.
SET LOCAL ROLE dados_owner;
CREATE TABLE dados.migrations (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  migration_id fundacao.identifier NOT NULL,
  owner_subject_id fundacao.identifier NOT NULL,
  owner_kind text NOT NULL CHECK (owner_kind IN ('human','service')),
  parent_id fundacao.identifier NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 128 AND name=btrim(name)),
  source_dialect text NOT NULL CHECK (source_dialect IN ('T-SQL','Snowflake','Redshift','Oracle','BigQuery','Teradata','PostgreSQL','MySQL')),
  target_framework text NOT NULL CHECK (target_framework IN ('SQL','Notebooks')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  deleted_at timestamptz,
  PRIMARY KEY (tenant_id,workspace_id,migration_id)
);
CREATE UNIQUE INDEX migrations_active_name ON dados.migrations(tenant_id,workspace_id,parent_id,lower(name)) WHERE deleted_at IS NULL;
CREATE TABLE dados.migration_sources (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  migration_id fundacao.identifier NOT NULL,
  source_id fundacao.identifier NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 5 AND 200 AND lower(right(name,4))='.sql'),
  source_sql text NOT NULL CHECK (octet_length(source_sql) BETWEEN 1 AND 262144),
  source_digest text NOT NULL CHECK (source_digest ~ '^sha256:[a-f0-9]{64}$'),
  revision integer NOT NULL DEFAULT 1 CHECK (revision>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id,workspace_id,migration_id,source_id),
  FOREIGN KEY (tenant_id,workspace_id,migration_id) REFERENCES dados.migrations(tenant_id,workspace_id,migration_id)
);
CREATE UNIQUE INDEX migration_source_name ON dados.migration_sources(tenant_id,workspace_id,migration_id,lower(name));
CREATE TABLE dados.migration_analyses (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  migration_id fundacao.identifier NOT NULL,
  source_id fundacao.identifier NOT NULL,
  analysis_id fundacao.identifier NOT NULL,
  source_dialect text NOT NULL,
  target_framework text NOT NULL,
  convert boolean NOT NULL,
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','running','succeeded','failed')),
  lease_id uuid,
  lease_until timestamptz,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  completed_at timestamptz,
  PRIMARY KEY (tenant_id,workspace_id,migration_id,analysis_id),
  FOREIGN KEY (tenant_id,workspace_id,migration_id,source_id)
    REFERENCES dados.migration_sources(tenant_id,workspace_id,migration_id,source_id),
  CHECK ((state='running')=(lease_id IS NOT NULL AND lease_until IS NOT NULL)),
  CHECK ((state IN ('succeeded','failed'))=(result IS NOT NULL AND completed_at IS NOT NULL))
);
CREATE INDEX migration_analyses_pending ON dados.migration_analyses(tenant_id,created_at,analysis_id) WHERE state IN ('queued','running');
ALTER TABLE dados.migrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.migrations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.migrations USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
ALTER TABLE dados.migration_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.migration_sources FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.migration_sources USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
ALTER TABLE dados.migration_analyses ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.migration_analyses FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.migration_analyses USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT,UPDATE ON dados.migrations,dados.migration_sources,dados.migration_analyses TO datacube_app;
CREATE POLICY system_scan ON dados.migration_analyses FOR SELECT TO datacube_system USING(state IN ('queued','running'));
GRANT SELECT(tenant_id,state,lease_until) ON dados.migration_analyses TO datacube_system;
RESET ROLE;
