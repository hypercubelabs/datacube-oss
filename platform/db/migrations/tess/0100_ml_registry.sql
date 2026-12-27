-- DAT-216: ML (containers/vers) record, separated from the LLM tess.models catalogue.
-- Schema identity is not its truncated name or timestamp: recreate generates another UUID.
SET LOCAL ROLE dados_owner;
ALTER TABLE dados.schemas ADD COLUMN namespace_generation uuid NOT NULL DEFAULT gen_random_uuid();
GRANT REFERENCES(tenant_id,workspace_id,catalog_name,schema_name) ON dados.schemas TO tess_owner;
RESET ROLE;
SET LOCAL ROLE fundacao_owner;
GRANT REFERENCES(tenant_id,workspace_id,asset_id) ON fundacao.assets TO tess_owner;
RESET ROLE;
GRANT USAGE ON SCHEMA dados TO tess_owner;
SET LOCAL ROLE tess_owner;
CREATE TABLE tess.registered_models (
 tenant_id fundacao.identifier NOT NULL,workspace_id fundacao.identifier NOT NULL,model_id fundacao.identifier NOT NULL,
 registry text NOT NULL CHECK(registry IN('catalog','workspace')),
 namespace_ref jsonb NOT NULL,namespace_generation text NOT NULL,
 catalog_name text,schema_name text,folder_id fundacao.identifier,
 name text NOT NULL CHECK(length(name) BETWEEN 1 AND 128),
 owner_subject_id fundacao.identifier NOT NULL,created_by fundacao.identifier NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 revision integer NOT NULL DEFAULT 1 CHECK(revision>0),description text NOT NULL DEFAULT '' CHECK(length(description)<=10000),
 tags jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(tags)='array' AND jsonb_array_length(tags)<=50),
 deleted_at timestamptz,deleted_by fundacao.identifier,
 live_catalog text GENERATED ALWAYS AS(CASE WHEN deleted_at IS NULL THEN catalog_name END) STORED,
 live_schema text GENERATED ALWAYS AS(CASE WHEN deleted_at IS NULL THEN schema_name END) STORED,
 live_folder fundacao.identifier GENERATED ALWAYS AS(CASE WHEN deleted_at IS NULL THEN folder_id END) STORED,
 PRIMARY KEY(tenant_id,workspace_id,model_id),
 CONSTRAINT registered_models_schema_fk FOREIGN KEY(tenant_id,workspace_id,live_catalog,live_schema) REFERENCES dados.schemas(tenant_id,workspace_id,catalog_name,schema_name) DEFERRABLE INITIALLY DEFERRED,
 CONSTRAINT registered_models_folder_fk FOREIGN KEY(tenant_id,workspace_id,live_folder) REFERENCES fundacao.assets(tenant_id,workspace_id,asset_id),
 CHECK(namespace_ref->>'tenantId'=tenant_id::text AND namespace_ref->>'workspaceId'=workspace_id::text),
 CHECK((registry='catalog' AND namespace_ref->>'kind'='schema' AND namespace_ref->>'id'=catalog_name||'.'||schema_name) OR (registry='workspace' AND namespace_ref->>'kind'='folder' AND namespace_ref->>'id'=folder_id::text)),
 CHECK((registry='catalog' AND catalog_name IS NOT NULL AND schema_name IS NOT NULL AND folder_id IS NULL) OR (registry='workspace' AND catalog_name IS NULL AND schema_name IS NULL AND folder_id IS NOT NULL))
);
CREATE UNIQUE INDEX registered_model_name ON tess.registered_models(tenant_id,workspace_id,registry,(coalesce(catalog_name,'')||'.'||coalesce(schema_name,'')||'.'||coalesce(folder_id::text,'')),lower(name)) WHERE deleted_at IS NULL;
CREATE TABLE tess.registered_model_versions (
 tenant_id fundacao.identifier NOT NULL,workspace_id fundacao.identifier NOT NULL,model_id fundacao.identifier NOT NULL,
 version_no integer NOT NULL CHECK(version_no>0),source_ref jsonb NOT NULL,artifact_ref jsonb NOT NULL,
 artifact_digest text NOT NULL CHECK(artifact_digest ~ '^sha256:[a-f0-9]{64}$'),
 signature jsonb,description text NOT NULL DEFAULT '' CHECK(length(description)<=10000),
 created_by fundacao.identifier NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,workspace_id,model_id,version_no),
 FOREIGN KEY(tenant_id,workspace_id,model_id) REFERENCES tess.registered_models(tenant_id,workspace_id,model_id)
);
CREATE TABLE tess.registered_model_aliases (
 tenant_id fundacao.identifier NOT NULL,workspace_id fundacao.identifier NOT NULL,model_id fundacao.identifier NOT NULL,
 alias_name text NOT NULL,alias_key text NOT NULL CHECK(alias_key=lower(alias_name)),version_no integer NOT NULL,
 PRIMARY KEY(tenant_id,workspace_id,model_id,alias_key),
 FOREIGN KEY(tenant_id,workspace_id,model_id,version_no) REFERENCES tess.registered_model_versions(tenant_id,workspace_id,model_id,version_no)
);
ALTER TABLE tess.registered_model_aliases ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.registered_model_aliases FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.registered_model_aliases USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT,UPDATE,DELETE ON tess.registered_model_aliases TO datacube_app;
ALTER TABLE tess.registered_models ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.registered_models FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.registered_models USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
ALTER TABLE tess.registered_model_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.registered_model_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.registered_model_versions USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT ON tess.registered_models,tess.registered_model_versions TO datacube_app;
GRANT UPDATE(name,revision,description,tags,updated_at,deleted_at,deleted_by,catalog_name,schema_name,namespace_ref) ON tess.registered_models TO datacube_app;
RESET ROLE;

-- Inheritance by container in the central evaluator: the model's own markings/checkpoints
-- continue to be applied; no new permission is granted in bootstrap.
GRANT USAGE ON SCHEMA tess TO fundacao_owner;
GRANT SELECT(tenant_id,workspace_id,model_id,registry,namespace_ref,namespace_generation,catalog_name,schema_name,folder_id) ON tess.registered_models TO fundacao_owner;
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
