-- DAT-103: Data Quality Monitoring. Five tables of the Data group, each canonical_storage of a concept (see contracts/concepts.yaml).
-- The background scheduler (datacube_system) only sees which tenants have won work, never setting or result.
SET LOCAL ROLE dados_owner;
CREATE TABLE dados.quality_schema_monitors (
  tenant_id fundacao.identifier NOT NULL,workspace_id fundacao.identifier NOT NULL,
  catalog_name text NOT NULL,schema_name text NOT NULL,
  anomaly_detection boolean NOT NULL,
  slices jsonb NOT NULL CHECK(jsonb_typeof(slices)='array' AND jsonb_array_length(slices)<=3),
  alerts_enabled boolean NOT NULL,
  recipients jsonb NOT NULL CHECK(jsonb_typeof(recipients)='array' AND jsonb_array_length(recipients)<=50),
  excluded_tables jsonb NOT NULL CHECK(jsonb_typeof(excluded_tables)='array'),
  owner_subject_id fundacao.identifier NOT NULL,owner_kind text NOT NULL CHECK(owner_kind IN('human','service')),owner_purpose text NOT NULL,
  revision integer NOT NULL CHECK(revision>0),
  created_by fundacao.identifier NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_by fundacao.identifier NOT NULL,updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  next_scan_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK(NOT alerts_enabled OR jsonb_array_length(recipients)>0),
  PRIMARY KEY(tenant_id,workspace_id,catalog_name,schema_name)
);
CREATE TABLE dados.quality_table_scans (
  tenant_id fundacao.identifier NOT NULL,workspace_id fundacao.identifier NOT NULL,scan_id fundacao.identifier NOT NULL,
  table_id text NOT NULL,catalog_name text NOT NULL,schema_name text NOT NULL,table_name text NOT NULL,dataset_id fundacao.identifier NOT NULL,
  version_no integer NOT NULL,
  state text NOT NULL CHECK(state IN('pending','done')),
  status text NOT NULL CHECK(status IN('healthy','unhealthy','training','error')),
  reasons jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(reasons)='array'),
  run_id fundacao.identifier,
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),scanned_at timestamptz,
  committed_at timestamptz,
  -- null_counts: nulls accumulated per column in the entire reading; null_pcts: percentage of commit lines only in the last 24 h (count difference).
  freshness jsonb,completeness jsonb,null_pcts jsonb,null_counts jsonb,slice_results jsonb,
  rows_total bigint CHECK(rows_total>=0),rows_written bigint CHECK(rows_written>=0),
  root_cause jsonb,impact text CHECK(impact IN('high','medium','low')),downstream_tables integer NOT NULL DEFAULT 0,downstream_queries integer NOT NULL DEFAULT 0,
  error text,
  PRIMARY KEY(tenant_id,workspace_id,scan_id)
);
CREATE INDEX quality_scans_by_table ON dados.quality_table_scans(tenant_id,workspace_id,table_id,started_at DESC);
CREATE INDEX quality_scans_pending ON dados.quality_table_scans(tenant_id,state) WHERE state='pending';
CREATE TABLE dados.quality_incidents (
  tenant_id fundacao.identifier NOT NULL,workspace_id fundacao.identifier NOT NULL,incident_id fundacao.identifier NOT NULL,
  table_id text NOT NULL,catalog_name text NOT NULL,schema_name text NOT NULL,table_name text NOT NULL,
  first_detected_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  reasons jsonb NOT NULL CHECK(jsonb_typeof(reasons)='array'),
  assigned_to fundacao.identifier,assigned_until timestamptz,
  dismissed_until timestamptz,
  resolved_at timestamptz,resolution text CHECK(resolution IN('auto_resolved','not_an_issue')),
  alerted_at timestamptz,alert_state text CHECK(alert_state IN('sent','no_channel')),
  CHECK((resolved_at IS NULL)=(resolution IS NULL)),
  PRIMARY KEY(tenant_id,workspace_id,incident_id)
);
-- An incident opened by table; the history solved stays.
CREATE UNIQUE INDEX quality_incident_open ON dados.quality_incidents(tenant_id,workspace_id,table_id) WHERE resolved_at IS NULL;
CREATE INDEX quality_incident_schema ON dados.quality_incidents(tenant_id,workspace_id,catalog_name,schema_name);
CREATE TABLE dados.quality_profile_monitors (
  tenant_id fundacao.identifier NOT NULL,workspace_id fundacao.identifier NOT NULL,table_id text NOT NULL,
  catalog_name text NOT NULL,schema_name text NOT NULL,table_name text NOT NULL,
  config jsonb NOT NULL CHECK(jsonb_typeof(config)='object'),
  owner_subject_id fundacao.identifier NOT NULL,owner_kind text NOT NULL CHECK(owner_kind IN('human','service')),owner_purpose text NOT NULL,
  revision integer NOT NULL CHECK(revision>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  next_refresh_at timestamptz,
  profile_dataset_id text,drift_dataset_id text,
  PRIMARY KEY(tenant_id,workspace_id,table_id)
);
CREATE TABLE dados.quality_profile_refreshes (
  tenant_id fundacao.identifier NOT NULL,workspace_id fundacao.identifier NOT NULL,refresh_id fundacao.identifier NOT NULL,table_id text NOT NULL,
  trigger text NOT NULL CHECK(trigger IN('manual','scheduled','create')),
  state text NOT NULL CHECK(state IN('pending','running','succeeded','failed')),
  run_id fundacao.identifier,
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),finished_at timestamptz,
  error text,
  metrics jsonb,
  -- publication phase: a run per metric table (the platform publishes a dataset per run)
  publish_runs jsonb,
  PRIMARY KEY(tenant_id,workspace_id,refresh_id),
  FOREIGN KEY(tenant_id,workspace_id,table_id) REFERENCES dados.quality_profile_monitors(tenant_id,workspace_id,table_id) ON DELETE CASCADE
);
CREATE INDEX quality_refresh_by_table ON dados.quality_profile_refreshes(tenant_id,workspace_id,table_id,started_at DESC);

ALTER TABLE dados.quality_schema_monitors ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.quality_schema_monitors FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.quality_schema_monitors TO datacube_app,dados_owner
  USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
ALTER TABLE dados.quality_table_scans ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.quality_table_scans FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.quality_table_scans TO datacube_app,dados_owner
  USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
ALTER TABLE dados.quality_incidents ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.quality_incidents FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.quality_incidents TO datacube_app,dados_owner
  USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
ALTER TABLE dados.quality_profile_monitors ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.quality_profile_monitors FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.quality_profile_monitors TO datacube_app,dados_owner
  USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
ALTER TABLE dados.quality_profile_refreshes ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.quality_profile_refreshes FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.quality_profile_refreshes TO datacube_app,dados_owner
  USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT,UPDATE,DELETE ON dados.quality_schema_monitors,dados.quality_table_scans,dados.quality_incidents,dados.quality_profile_monitors,dados.quality_profile_refreshes TO datacube_app;

-- Scheduler: tenant_id only and what wins, without names, configuration or results.
GRANT USAGE ON SCHEMA dados TO datacube_system;
CREATE POLICY system_quality_scan ON dados.quality_schema_monitors FOR SELECT TO datacube_system USING(anomaly_detection);
GRANT SELECT(tenant_id,anomaly_detection,next_scan_at) ON dados.quality_schema_monitors TO datacube_system;
CREATE POLICY system_quality_scan ON dados.quality_table_scans FOR SELECT TO datacube_system USING(state='pending');
GRANT SELECT(tenant_id,state) ON dados.quality_table_scans TO datacube_system;
CREATE POLICY system_quality_scan ON dados.quality_profile_monitors FOR SELECT TO datacube_system USING(next_refresh_at IS NOT NULL);
GRANT SELECT(tenant_id,next_refresh_at) ON dados.quality_profile_monitors TO datacube_system;
CREATE POLICY system_quality_scan ON dados.quality_profile_refreshes FOR SELECT TO datacube_system USING(state IN('pending','running'));
GRANT SELECT(tenant_id,state) ON dados.quality_profile_refreshes TO datacube_system;
CREATE FUNCTION dados.quality_due_tenants(at timestamptz) RETURNS TABLE(tenant_id text)
  LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,dados AS $$
    SELECT m.tenant_id::text FROM dados.quality_schema_monitors m WHERE m.anomaly_detection AND m.next_scan_at<=at
    UNION SELECT s.tenant_id::text FROM dados.quality_table_scans s WHERE s.state='pending'
    UNION SELECT p.tenant_id::text FROM dados.quality_profile_monitors p WHERE p.next_refresh_at<=at
    UNION SELECT r.tenant_id::text FROM dados.quality_profile_refreshes r WHERE r.state IN('pending','running')
  $$;
REVOKE ALL ON FUNCTION dados.quality_due_tenants(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dados.quality_due_tenants(timestamptz) TO datacube_system;
RESET ROLE;
