-- DAT-221: Declared definitions about current sources. It is not value storage.
SET LOCAL ROLE tess_owner;
CREATE TABLE tess.feature_definitions (
 tenant_id fundacao.identifier NOT NULL,workspace_id fundacao.identifier NOT NULL,feature_id fundacao.identifier NOT NULL,
 home_folder fundacao.identifier NOT NULL,kind text NOT NULL CHECK(kind IN('table','view','service')),name text NOT NULL CHECK(length(name) BETWEEN 1 AND 128),
 config jsonb NOT NULL CHECK(jsonb_typeof(config)='object' AND config->>'kind'=kind),column_types jsonb NOT NULL CHECK(jsonb_typeof(column_types)='array'),
 description text NOT NULL DEFAULT '' CHECK(length(description)<=4000),tags jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(tags)='array' AND jsonb_array_length(tags)<=50),
 owner_subject_id fundacao.identifier NOT NULL,created_by fundacao.identifier NOT NULL,revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),deleted_at timestamptz,deleted_by fundacao.identifier,
 PRIMARY KEY(tenant_id,workspace_id,feature_id),FOREIGN KEY(tenant_id,workspace_id,home_folder) REFERENCES fundacao.assets(tenant_id,workspace_id,asset_id)
);
CREATE UNIQUE INDEX feature_name ON tess.feature_definitions(tenant_id,workspace_id,home_folder,lower(name)) WHERE deleted_at IS NULL;
ALTER TABLE tess.feature_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.feature_definitions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.feature_definitions USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT ON tess.feature_definitions TO datacube_app;
GRANT UPDATE(name,description,tags,config,column_types,revision,updated_at,deleted_at,deleted_by) ON tess.feature_definitions TO datacube_app;
RESET ROLE;
GRANT SELECT(tenant_id,workspace_id,feature_id,home_folder) ON tess.feature_definitions TO fundacao_owner;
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
    UNION ALL SELECT 'folder',f.home_folder FROM tess.feature_definitions f WHERE p_kind='feature-definition' AND f.tenant_id=p_tenant AND f.workspace_id=p_workspace AND f.feature_id=p_id AND NOT EXISTS(SELECT 1 FROM fundacao.deletion_ledger l WHERE l.tenant_id=p_tenant AND l.workspace_id=p_workspace AND l.resource_kind=p_kind AND l.resource_id=p_id)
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
