-- DAT-102: ABAC governance. Preserves DAT-101 data: only ALTER, new tables and backfill.
-- Functions have become the object of the catalog: the body continues in fundacao.artifacts (kind='function'); here is only the name link.
SET LOCAL ROLE dados_owner;
ALTER TABLE dados.governed_tags ADD COLUMN propagation boolean NOT NULL DEFAULT false;
ALTER TABLE dados.governed_tags ADD COLUMN created_at timestamptz NOT NULL DEFAULT clock_timestamp();
ALTER TABLE dados.governed_tags ADD COLUMN updated_at timestamptz NOT NULL DEFAULT clock_timestamp();
GRANT UPDATE(propagation,created_at,updated_at) ON dados.governed_tags TO datacube_app;
CREATE TABLE dados.function_names (
  tenant_id fundacao.identifier NOT NULL,workspace_id fundacao.identifier NOT NULL,
  catalog_name text NOT NULL,schema_name text NOT NULL,function_name text NOT NULL CHECK(function_name ~ '^[A-Za-z_][A-Za-z0-9_]{0,254}$'),
  artifact_id fundacao.identifier NOT NULL,artifact_version text NOT NULL,
  owner_subject_id fundacao.identifier,owner_kind text CHECK(owner_kind IN('human','service','group')),
  comment text,parameters jsonb NOT NULL DEFAULT '[]',return_type text NOT NULL,language text NOT NULL CHECK(language IN('sql','python')),
  deterministic boolean NOT NULL DEFAULT false,revision integer NOT NULL CHECK(revision>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),deleted_at timestamptz,
  PRIMARY KEY(tenant_id,workspace_id,artifact_id)
);
CREATE UNIQUE INDEX function_name_unique ON dados.function_names(tenant_id,workspace_id,catalog_name,schema_name,function_name) WHERE deleted_at IS NULL;
CREATE TABLE dados.tag_automations (
  tenant_id fundacao.identifier NOT NULL,workspace_id fundacao.identifier NOT NULL,automation_id fundacao.identifier NOT NULL,
  name text NOT NULL CHECK(char_length(name) BETWEEN 1 AND 256),definition jsonb NOT NULL CHECK(jsonb_typeof(definition)='object'),
  owner_subject_id fundacao.identifier NOT NULL,owner_kind text NOT NULL CHECK(owner_kind IN('human','service')),
  status text NOT NULL CHECK(status IN('active','paused')),revision integer NOT NULL CHECK(revision>0),
  last_run_at timestamptz,assets_targeted integer,next_run_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),deleted_at timestamptz,
  PRIMARY KEY(tenant_id,workspace_id,automation_id)
);
CREATE TABLE dados.tag_automation_runs (
  tenant_id fundacao.identifier NOT NULL,workspace_id fundacao.identifier NOT NULL,run_id fundacao.identifier NOT NULL,automation_id fundacao.identifier NOT NULL,
  started_at timestamptz NOT NULL,finished_at timestamptz NOT NULL,assets_targeted integer NOT NULL,assets_changed integer NOT NULL,
  PRIMARY KEY(tenant_id,workspace_id,run_id)
);
ALTER TABLE dados.function_names ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.function_names FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.function_names TO datacube_app,dados_owner
  USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
ALTER TABLE dados.tag_automations ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.tag_automations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.tag_automations TO datacube_app,dados_owner
  USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
ALTER TABLE dados.tag_automation_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.tag_automation_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.tag_automation_runs TO datacube_app,dados_owner
  USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT,UPDATE ON dados.function_names,dados.tag_automations,dados.tag_automation_runs TO datacube_app;
RESET ROLE;
-- Functions already recorded as artifact: they gain a catalog.schema.fn name (workspace.default.<id normalized>), without losing any.
INSERT INTO dados.function_names(tenant_id,workspace_id,catalog_name,schema_name,function_name,artifact_id,artifact_version,comment,parameters,return_type,language,deterministic,revision,created_at,updated_at)
SELECT tenant_id,workspace_id,'workspace','default',
  CASE WHEN n=1 THEN base ELSE left(base,240)||'_'||n END,artifact_id,version,NULL,params,rtype,'sql',false,1,created_at,created_at
FROM (
  SELECT *,row_number() OVER (PARTITION BY tenant_id,workspace_id,base ORDER BY artifact_id) AS n FROM (
    SELECT DISTINCT ON(a.tenant_id,a.workspace_id,a.artifact_id) a.tenant_id,a.workspace_id,a.artifact_id,a.version,a.created_at,
      CASE WHEN regexp_replace(lower(a.artifact_id),'[^a-z0-9_]+','_','g') ~ '^[a-z_]' THEN left(regexp_replace(lower(a.artifact_id),'[^a-z0-9_]+','_','g'),200)
           ELSE 'f_'||left(regexp_replace(lower(a.artifact_id),'[^a-z0-9_]+','_','g'),200) END AS base,
      coalesce((SELECT jsonb_agg(jsonb_build_object('name',p,'type','string')) FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(c.body->'parameters')='array' THEN c.body->'parameters' ELSE '[]'::jsonb END) p),'[]'::jsonb) AS params,
      coalesce(c.body->>'returnType','string') AS rtype
    FROM fundacao.artifacts a
    CROSS JOIN LATERAL (SELECT CASE WHEN a.content IS NOT NULL AND a.content ~ '^\s*\{' THEN a.content::jsonb ELSE '{}'::jsonb END AS body) c
    WHERE a.kind='function' ORDER BY a.tenant_id,a.workspace_id,a.artifact_id,a.created_at DESC,a.version DESC
  ) d
) r;
-- The policies recorded with the old id point to the full name; the ancient artifact continues to solve.
UPDATE dados.data_policies p SET definition=jsonb_set(p.definition,'{functionName}',to_jsonb(f.catalog_name||'.'||f.schema_name||'.'||f.function_name))
FROM (SELECT DISTINCT ON(tenant_id,artifact_id) * FROM dados.function_names ORDER BY tenant_id,artifact_id,workspace_id) f
WHERE f.tenant_id=p.tenant_id AND p.definition->>'functionName'=f.artifact_id;
-- Function inherits from schema and catalog (EXECUTE/READ), as the table.
CREATE OR REPLACE FUNCTION fundacao.item_policy_targets(p_tenant text, p_workspace text, p_kind text, p_id text, p_operation text)
RETURNS TABLE (kind text, id text) LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = pg_catalog, fundacao, dados AS $$
  WITH RECURSIVE original AS (
    SELECT * FROM fundacao.asset_policy_targets(p_tenant,p_workspace,p_kind,p_id,p_operation)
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
      AND ((l.resource_kind='schema' AND l.resource_id=n.catalog_name||'.'||n.schema_name) OR (l.resource_kind='catalog' AND l.resource_id=n.catalog_name)));
$$;
ALTER FUNCTION fundacao.item_policy_targets(text,text,text,text,text) OWNER TO fundacao_owner;
REVOKE ALL ON FUNCTION fundacao.item_policy_targets(text,text,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fundacao.item_policy_targets(text,text,text,text,text) TO datacube_app;
