-- DAT-104: Data Classification. Catalog configuration, column detections, auto-tagging by class,
-- scan and custom classifiers. All table with FORCE RLS by app.tenant_id.
SET LOCAL ROLE dados_owner;

-- A line by catalog HABILITADO. Disable deletes the line (the tags already applied stay).
CREATE TABLE dados.data_classification_configs(
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  catalog_name text NOT NULL CHECK(char_length(catalog_name) BETWEEN 1 AND 128),
  scope text NOT NULL DEFAULT 'all' CHECK(scope IN('all','selected')),
  schemas text[] NOT NULL DEFAULT '{}' CHECK(cardinality(schemas)<=1000),
  excluded_schemas text[] NOT NULL DEFAULT '{}' CHECK(cardinality(excluded_schemas)<=1000),
  revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
  updated_by fundacao.identifier NOT NULL,
  updated_by_kind text NOT NULL DEFAULT 'human' CHECK(updated_by_kind IN('human','service')),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_scan_at timestamptz,
  full_scan_requested boolean NOT NULL DEFAULT true,
  next_scan_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  tables_scanned_total integer NOT NULL DEFAULT 0 CHECK(tables_scanned_total>=0),
  PRIMARY KEY(tenant_id,workspace_id,catalog_name)
);

CREATE TABLE dados.data_classification_detections(
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  detection_id text NOT NULL,
  catalog_name text NOT NULL,
  schema_name text NOT NULL,
  table_name text NOT NULL,
  dataset_id fundacao.identifier NOT NULL,
  column_name text NOT NULL,
  class_key text NOT NULL CHECK(char_length(class_key) BETWEEN 1 AND 128),
  classifier_id text,
  confidence real NOT NULL CHECK(confidence>=0 AND confidence<=1),
  first_detected_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_detected_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  excluded boolean NOT NULL DEFAULT false,
  review_status text CHECK(review_status IN('tagged','excluded')),
  tag_applied boolean NOT NULL DEFAULT false,
  masked_samples text[] NOT NULL DEFAULT '{}' CHECK(cardinality(masked_samples)<=5),
  tag_key text NOT NULL,
  tag_value text,
  PRIMARY KEY(tenant_id,workspace_id,detection_id),
  UNIQUE(tenant_id,workspace_id,dataset_id,column_name,class_key)
);
CREATE INDEX data_classification_detections_by_class ON dados.data_classification_detections(tenant_id,workspace_id,catalog_name,class_key);

-- catalog_name = '' is the workspace default; a catalog name overlaps. States: default (inherited), active, inactive.
CREATE TABLE dados.data_classification_auto_tagging(
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  class_key text NOT NULL CHECK(char_length(class_key) BETWEEN 1 AND 128),
  catalog_name text NOT NULL DEFAULT '',
  state text NOT NULL CHECK(state IN('active','inactive')),
  updated_by fundacao.identifier NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(tenant_id,workspace_id,class_key,catalog_name)
);

-- work: list of scan tables with the state of each sample reading (reading is asynchronous, between ticks).
CREATE TABLE dados.data_classification_scans(
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  scan_id fundacao.identifier NOT NULL,
  catalog_name text NOT NULL,
  kind text NOT NULL CHECK(kind IN('incremental','full')),
  state text NOT NULL CHECK(state IN('queued','running','succeeded','failed')),
  requested_by fundacao.identifier NOT NULL,
  requested_by_kind text NOT NULL DEFAULT 'human' CHECK(requested_by_kind IN('human','service')),
  since timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  started_at timestamptz,
  finished_at timestamptz,
  tables_scanned integer NOT NULL DEFAULT 0 CHECK(tables_scanned>=0),
  errors integer NOT NULL DEFAULT 0 CHECK(errors>=0),
  error_messages jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(error_messages)='array'),
  work jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(work)='array'),
  PRIMARY KEY(tenant_id,workspace_id,scan_id)
);
CREATE INDEX data_classification_scans_open ON dados.data_classification_scans(tenant_id,workspace_id,catalog_name) WHERE state IN('queued','running');

CREATE TABLE dados.data_classifiers(
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  classifier_id fundacao.identifier NOT NULL,
  tag_key text NOT NULL CHECK(char_length(tag_key) BETWEEN 1 AND 256),
  tag_value text CHECK(char_length(tag_value) BETWEEN 1 AND 256),
  description text CHECK(char_length(description) BETWEEN 1 AND 2000),
  columns jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(columns)='array' AND jsonb_array_length(columns)<=10),
  rule jsonb NOT NULL CHECK(jsonb_typeof(rule)='object'),
  summary text NOT NULL,
  preview jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(preview)='array'),
  state text NOT NULL DEFAULT 'active' CHECK(state IN('active','suspended')),
  suspended_reason text,
  revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
  created_by fundacao.identifier NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_by fundacao.identifier NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(tenant_id,workspace_id,classifier_id)
);

ALTER TABLE dados.data_classification_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.data_classification_configs FORCE ROW LEVEL SECURITY;
ALTER TABLE dados.data_classification_detections ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.data_classification_detections FORCE ROW LEVEL SECURITY;
ALTER TABLE dados.data_classification_auto_tagging ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.data_classification_auto_tagging FORCE ROW LEVEL SECURITY;
ALTER TABLE dados.data_classification_scans ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.data_classification_scans FORCE ROW LEVEL SECURITY;
ALTER TABLE dados.data_classifiers ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.data_classifiers FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.data_classification_configs TO datacube_app,dados_owner
  USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
CREATE POLICY tenant_isolation ON dados.data_classification_detections TO datacube_app,dados_owner
  USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
CREATE POLICY tenant_isolation ON dados.data_classification_auto_tagging TO datacube_app,dados_owner
  USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
CREATE POLICY tenant_isolation ON dados.data_classification_scans TO datacube_app,dados_owner
  USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
CREATE POLICY tenant_isolation ON dados.data_classifiers TO datacube_app,dados_owner
  USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT,UPDATE,DELETE ON dados.data_classification_configs,dados.data_classification_detections,dados.data_classification_auto_tagging,dados.data_classification_scans,dados.data_classifiers TO datacube_app;

-- The scheduler discovers which tenants have lost scan without reading rating data: only tenant_id and maturity.
GRANT USAGE ON SCHEMA dados TO datacube_system;
CREATE POLICY system_scan ON dados.data_classification_configs FOR SELECT TO datacube_system USING(true);
CREATE POLICY system_scan ON dados.data_classification_scans FOR SELECT TO datacube_system USING(true);
GRANT SELECT(tenant_id,next_scan_at) ON dados.data_classification_configs TO datacube_system;
GRANT SELECT(tenant_id,state) ON dados.data_classification_scans TO datacube_system;
RESET ROLE;
