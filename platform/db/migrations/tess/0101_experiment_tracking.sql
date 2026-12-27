-- DAT-220: Tracking reported. It is not another execution engine or byte warehouse.
SET LOCAL ROLE tess_owner;
CREATE TABLE tess.experiments (
 tenant_id fundacao.identifier NOT NULL,workspace_id fundacao.identifier NOT NULL,experiment_id fundacao.identifier NOT NULL,
 home_folder fundacao.identifier NOT NULL,name text NOT NULL CHECK(length(name) BETWEEN 1 AND 128),
 description text NOT NULL DEFAULT '' CHECK(length(description)<=4000),tags jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(tags)='array' AND jsonb_array_length(tags)<=50),
 owner_subject_id fundacao.identifier NOT NULL,created_by fundacao.identifier NOT NULL,revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),deleted_at timestamptz,deleted_by fundacao.identifier,
 PRIMARY KEY(tenant_id,workspace_id,experiment_id),FOREIGN KEY(tenant_id,workspace_id,home_folder) REFERENCES fundacao.assets(tenant_id,workspace_id,asset_id)
);
CREATE UNIQUE INDEX experiment_name ON tess.experiments(tenant_id,workspace_id,home_folder,lower(name)) WHERE deleted_at IS NULL;
CREATE TABLE tess.experiment_runs (
 tenant_id fundacao.identifier NOT NULL,workspace_id fundacao.identifier NOT NULL,run_id fundacao.identifier NOT NULL,experiment_id fundacao.identifier NOT NULL,
 name text NOT NULL CHECK(length(name) BETWEEN 1 AND 128),description text NOT NULL DEFAULT '' CHECK(length(description)<=4000),
 tags jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(tags)='array' AND jsonb_array_length(tags)<=50),
 params jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(params)='array' AND jsonb_array_length(params)<=50),
 state text NOT NULL DEFAULT 'RUNNING' CHECK(state IN('RUNNING','FINISHED','FAILED','KILLED')),
 started_at timestamptz NOT NULL,ended_at timestamptz,execution_ref jsonb,
 created_by fundacao.identifier NOT NULL,revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),deleted_at timestamptz,deleted_by fundacao.identifier,
 PRIMARY KEY(tenant_id,workspace_id,run_id),FOREIGN KEY(tenant_id,workspace_id,experiment_id) REFERENCES tess.experiments(tenant_id,workspace_id,experiment_id),
 CHECK((state='RUNNING' AND ended_at IS NULL) OR (state<>'RUNNING' AND ended_at>=started_at)),
 CHECK(execution_ref IS NULL OR (execution_ref->>'tenantId'=tenant_id::text AND execution_ref->>'workspaceId'=workspace_id::text AND execution_ref->>'kind'='run'))
);
CREATE INDEX experiment_run_order ON tess.experiment_runs(tenant_id,workspace_id,experiment_id,started_at DESC,run_id);
CREATE TABLE tess.experiment_metrics (
 tenant_id fundacao.identifier NOT NULL,workspace_id fundacao.identifier NOT NULL,run_id fundacao.identifier NOT NULL,
 metric_key text NOT NULL CHECK(length(metric_key) BETWEEN 1 AND 250),step integer NOT NULL CHECK(step>=0),observed_at timestamptz NOT NULL,
 value double precision NOT NULL CHECK(value>'-Infinity'::double precision AND value<'Infinity'::double precision),
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,workspace_id,run_id,metric_key,step,observed_at),FOREIGN KEY(tenant_id,workspace_id,run_id) REFERENCES tess.experiment_runs(tenant_id,workspace_id,run_id)
);
CREATE TABLE tess.experiment_artifacts (
 tenant_id fundacao.identifier NOT NULL,workspace_id fundacao.identifier NOT NULL,run_id fundacao.identifier NOT NULL,artifact_id fundacao.identifier NOT NULL,
 label text NOT NULL CHECK(length(label) BETWEEN 1 AND 128),source_ref jsonb NOT NULL,artifact_ref jsonb NOT NULL,artifact_digest text NOT NULL CHECK(artifact_digest ~ '^sha256:[a-f0-9]{64}$'),
 signature jsonb,description text NOT NULL DEFAULT '' CHECK(length(description)<=4000),created_by fundacao.identifier NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,workspace_id,run_id,artifact_id),FOREIGN KEY(tenant_id,workspace_id,run_id) REFERENCES tess.experiment_runs(tenant_id,workspace_id,run_id),
 UNIQUE(tenant_id,workspace_id,artifact_id)
);
CREATE UNIQUE INDEX experiment_artifact_label ON tess.experiment_artifacts(tenant_id,workspace_id,run_id,lower(label));
CREATE TABLE tess.experiment_model_links (
 tenant_id fundacao.identifier NOT NULL,workspace_id fundacao.identifier NOT NULL,run_id fundacao.identifier NOT NULL,artifact_id fundacao.identifier NOT NULL,
 model_id fundacao.identifier NOT NULL,version_no integer NOT NULL,created_by fundacao.identifier NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,workspace_id,run_id,artifact_id,model_id,version_no),
 FOREIGN KEY(tenant_id,workspace_id,run_id,artifact_id) REFERENCES tess.experiment_artifacts(tenant_id,workspace_id,run_id,artifact_id),
 FOREIGN KEY(tenant_id,workspace_id,model_id,version_no) REFERENCES tess.registered_model_versions(tenant_id,workspace_id,model_id,version_no)
);
ALTER TABLE tess.experiments ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.experiments FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.experiments USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
ALTER TABLE tess.experiment_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.experiment_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.experiment_runs USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
ALTER TABLE tess.experiment_metrics ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.experiment_metrics FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.experiment_metrics USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
ALTER TABLE tess.experiment_artifacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.experiment_artifacts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.experiment_artifacts USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
ALTER TABLE tess.experiment_model_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.experiment_model_links FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.experiment_model_links USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT ON tess.experiments,tess.experiment_runs,tess.experiment_metrics,tess.experiment_artifacts,tess.experiment_model_links TO datacube_app;
GRANT UPDATE(name,description,tags,revision,updated_at,deleted_at,deleted_by) ON tess.experiments TO datacube_app;
GRANT UPDATE(name,description,tags,params,state,ended_at,revision,updated_at,deleted_at,deleted_by) ON tess.experiment_runs TO datacube_app;
GRANT SELECT(tenant_id,workspace_id,experiment_id,home_folder) ON tess.experiments TO fundacao_owner;
GRANT SELECT(tenant_id,workspace_id,run_id,experiment_id) ON tess.experiment_runs TO fundacao_owner;
GRANT SELECT(tenant_id,workspace_id,run_id,artifact_id) ON tess.experiment_artifacts TO fundacao_owner;
RESET ROLE;

-- Live heritage: artifact → tracking run → experiment → Home.
CREATE OR REPLACE FUNCTION fundacao.item_policy_targets(p_tenant text, p_workspace text, p_kind text, p_id text, p_operation text)
RETURNS TABLE (kind text, id text) LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = pg_catalog, fundacao, dados AS $$
  WITH RECURSIVE original AS (
    SELECT * FROM fundacao.asset_policy_targets(p_tenant,p_workspace,p_kind,p_id,p_operation)
  ), ml_parent AS (
    SELECT m.namespace_ref->>'kind' AS kind,m.namespace_ref->>'id' AS id
    FROM tess.registered_models m
    WHERE p_kind IN('registered-model','registered-model-version') AND m.tenant_id=p_tenant AND m.workspace_id=p_workspace AND m.model_id=p_id
      AND NOT EXISTS(SELECT 1 FROM fundacao.deletion_ledger l WHERE l.tenant_id=p_tenant AND l.workspace_id=p_workspace AND l.resource_kind='registered-model' AND l.resource_id=p_id)
      AND ((m.registry='catalog' AND EXISTS(SELECT 1 FROM dados.schemas d WHERE d.tenant_id=m.tenant_id AND d.workspace_id=m.workspace_id AND d.catalog_name=m.catalog_name AND d.schema_name=m.schema_name AND d.namespace_generation::text=m.namespace_generation))
        OR (m.registry='workspace' AND m.namespace_generation=m.folder_id::text AND EXISTS(SELECT 1 FROM fundacao.assets a WHERE a.tenant_id=m.tenant_id AND a.workspace_id=m.workspace_id AND a.asset_id=m.folder_id AND a.kind='folder' AND a.deleted_at IS NULL)))

    UNION ALL SELECT 'folder',e.home_folder::text FROM tess.experiments e
      WHERE p_kind='ml-experiment' AND e.tenant_id=p_tenant AND e.workspace_id=p_workspace AND e.experiment_id=p_id
      AND NOT EXISTS(SELECT 1 FROM fundacao.deletion_ledger l WHERE l.tenant_id=p_tenant AND l.workspace_id=p_workspace AND l.resource_kind='ml-experiment' AND l.resource_id=p_id)
    UNION ALL SELECT 'ml-experiment',r.experiment_id::text FROM tess.experiment_runs r
      WHERE p_kind='tracking-run' AND r.tenant_id=p_tenant AND r.workspace_id=p_workspace AND r.run_id=p_id
      AND NOT EXISTS(SELECT 1 FROM fundacao.deletion_ledger l WHERE l.tenant_id=p_tenant AND l.workspace_id=p_workspace AND l.resource_kind='tracking-run' AND l.resource_id=p_id)
    UNION ALL SELECT 'tracking-run',a.run_id::text FROM tess.experiment_artifacts a
      WHERE p_kind='tracking-artifact' AND a.tenant_id=p_tenant AND a.workspace_id=p_workspace AND a.artifact_id=p_id
      AND NOT EXISTS(SELECT 1 FROM fundacao.deletion_ledger l WHERE l.tenant_id=p_tenant AND l.workspace_id=p_workspace AND l.resource_kind='tracking-artifact' AND l.resource_id=p_id)
  ), chain AS (
    SELECT a.asset_id,a.kind,a.parent_id,a.workspace_role,ARRAY[a.asset_id::text] AS visited,0 AS depth
      FROM fundacao.assets a WHERE a.tenant_id=p_tenant AND a.workspace_id=p_workspace AND a.asset_id=p_id AND a.kind=p_kind
    UNION ALL
    SELECT a.asset_id,a.kind,a.parent_id,a.workspace_role,c.visited||a.asset_id::text,c.depth+1
      FROM chain c JOIN fundacao.assets a ON a.tenant_id=p_tenant AND a.workspace_id=p_workspace AND a.asset_id=c.parent_id
      WHERE c.depth<127 AND NOT a.asset_id::text=ANY(c.visited)
  ), namespace AS (
    SELECT n.catalog_name,n.schema_name FROM dados.table_names n
      WHERE p_kind='dataset' AND n.tenant_id=p_tenant AND n.workspace_id=p_workspace AND n.dataset_id=p_id
    UNION ALL SELECT split_part(p_id,'.',1),split_part(p_id,'.',2) WHERE p_kind IN('schema','function')
  )
  SELECT * FROM original
  UNION
  SELECT c.kind,c.asset_id::text FROM chain c WHERE c.depth>0 AND c.kind='folder'
    AND coalesce(c.workspace_role,'') NOT IN ('root','users') AND p_operation IN ('execute','delete','publish','grant','replace_snapshot')
    AND EXISTS (SELECT 1 FROM original WHERE kind=p_kind AND id=p_id)
  UNION
  SELECT 'schema',n.catalog_name||'.'||n.schema_name FROM namespace n WHERE p_kind IN('dataset','function')
    AND p_operation IN ('read','execute','write','delete','publish','grant','replace_snapshot') AND EXISTS (SELECT 1 FROM original)
    AND NOT EXISTS (SELECT 1 FROM fundacao.deletion_ledger l WHERE l.tenant_id=p_tenant AND l.workspace_id=p_workspace
      AND ((l.resource_kind='schema' AND l.resource_id=n.catalog_name||'.'||n.schema_name) OR (l.resource_kind='catalog' AND l.resource_id=n.catalog_name)))
  UNION
  SELECT 'catalog',n.catalog_name FROM namespace n
    WHERE (p_operation IN ('read','execute','write','delete','publish','grant','replace_snapshot') OR p_kind='schema' AND p_operation IN('create_volume','create_function')) AND EXISTS (SELECT 1 FROM original)
    AND NOT EXISTS (SELECT 1 FROM fundacao.deletion_ledger l WHERE l.tenant_id=p_tenant AND l.workspace_id=p_workspace
      AND ((l.resource_kind='schema' AND l.resource_id=n.catalog_name||'.'||n.schema_name) OR (l.resource_kind='catalog' AND l.resource_id=n.catalog_name)))
  UNION SELECT inherited.kind,inherited.id FROM ml_parent p
    CROSS JOIN LATERAL fundacao.item_policy_targets(p_tenant,p_workspace,p.kind,p.id,p_operation) inherited;
$$;
ALTER FUNCTION fundacao.item_policy_targets(text,text,text,text,text) OWNER TO fundacao_owner;
REVOKE ALL ON FUNCTION fundacao.item_policy_targets(text,text,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fundacao.item_policy_targets(text,text,text,text,text) TO datacube_app;
RESET ROLE;
