-- DAT-248 (E6-23): Only the record of Catalog models, as in Databricks (Unity Catalog). The models recorded in the workspace
-- register (registry='workspace', in the Home of which created) pass to the standard scheme workspace.default of the same workspace.
-- lose: id, owner, author, dates, description, tags, versions, aliases, links with runs, recent, favorites, rules of access of the model itself
-- and Recycle Bin remain equal. Change only the place (and revision, for old If-Match not valid) and the name, which goes after the rule
-- Catalog (small, digits and _); when another live model of the scheme already has the name, the new one gets a short and stable suffix.
-- Then the table only accepts registry='catalog': an installation is born without the old record.

-- 1) The standard scheme. The installation is born with workspace.default (catalog/src/namespaces.ts, ensureDefaultNamespaces); the INSERT only covers the
--    workspace that has old model and still doesn't have the schema. Owner is the one who created the first model, like in bootstrap.
INSERT INTO dados.catalogs(tenant_id,workspace_id,catalog_name,owner_subject_id)
SELECT DISTINCT ON(tenant_id,workspace_id) tenant_id,workspace_id,'workspace',owner_subject_id
  FROM tess.registered_models WHERE registry='workspace' ORDER BY tenant_id,workspace_id,created_at,model_id
ON CONFLICT DO NOTHING;
INSERT INTO dados.schemas(tenant_id,workspace_id,catalog_name,schema_name,owner_subject_id)
SELECT DISTINCT ON(tenant_id,workspace_id) tenant_id,workspace_id,'workspace','default',owner_subject_id
  FROM tess.registered_models WHERE registry='workspace' ORDER BY tenant_id,workspace_id,created_at,model_id
ON CONFLICT DO NOTHING;

-- 2) Each old model goes to workspace.default with a valid name of Catalog (without accent, minuscule, _ in place of the rest, up to 63).
--    Repeated live name (with model that was already in the scheme or among those arriving) wins _ and 6 letters of id md5.
WITH moved AS (
  SELECT m.tenant_id,m.workspace_id,m.model_id,m.created_at,m.deleted_at,
    coalesce(nullif(left(regexp_replace(regexp_replace(lower(regexp_replace(normalize(m.name,NFD),'[̀-ͯ]','','g')),'[^a-z0-9]+','_','g'),'^_+|_+$','','g'),63),''),'model') AS base
  FROM tess.registered_models m WHERE m.registry='workspace'
), ranked AS (
  SELECT v.*,
    row_number() OVER (PARTITION BY v.tenant_id,v.workspace_id,v.base,(v.deleted_at IS NULL) ORDER BY v.created_at,v.model_id) AS rn,
    EXISTS(SELECT 1 FROM tess.registered_models c WHERE c.tenant_id=v.tenant_id AND c.workspace_id=v.workspace_id AND c.registry='catalog'
      AND c.catalog_name='workspace' AND c.schema_name='default' AND c.deleted_at IS NULL AND lower(c.name)=v.base) AS taken
  FROM moved v
)
UPDATE tess.registered_models m SET
  registry='catalog',catalog_name='workspace',schema_name='default',folder_id=NULL,
  namespace_ref=jsonb_build_object('tenantId',m.tenant_id,'workspaceId',m.workspace_id,'kind','schema','id','workspace.default','version','v1'),
  namespace_generation=d.namespace_generation::text,
  name=CASE WHEN r.deleted_at IS NOT NULL OR (r.rn=1 AND NOT r.taken) THEN r.base ELSE left(r.base,56)||'_'||substr(md5(m.model_id),1,6) END,
  revision=m.revision+1
FROM ranked r JOIN dados.schemas d ON d.tenant_id=r.tenant_id AND d.workspace_id=r.workspace_id AND d.catalog_name='workspace' AND d.schema_name='default'
WHERE m.tenant_id=r.tenant_id AND m.workspace_id=r.workspace_id AND m.model_id=r.model_id;

-- 3) From now on, only the Catalog record. The FK of the scheme is postponed: check now, before changing the table.
SET CONSTRAINTS tess.registered_models_schema_fk IMMEDIATE;
SET LOCAL ROLE tess_owner;
ALTER TABLE tess.registered_models ADD CONSTRAINT registered_models_catalog_only CHECK (registry='catalog');
RESET ROLE;
