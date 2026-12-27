SET LOCAL ROLE dados_owner;
ALTER TABLE dados.table_names DROP CONSTRAINT table_names_tags_size;
ALTER TABLE dados.table_names ADD CONSTRAINT table_names_tags_size CHECK(cardinality(tags)<=50);
ALTER TABLE dados.table_column_metadata DROP CONSTRAINT table_column_metadata_tags_check;
ALTER TABLE dados.table_column_metadata ADD CONSTRAINT table_column_metadata_tags_check CHECK(cardinality(tags)<=50);
CREATE FUNCTION dados.table_tags_projection() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,dados,fundacao AS $$
BEGIN
  PERFORM fundacao.merge_tag_labels(NEW.tenant_id,NEW.workspace_id,'dataset',NEW.dataset_id,NEW.tags,NEW.created_by);
  RETURN NEW;
END $$;
CREATE TRIGGER table_tags_projection AFTER UPDATE OF tags ON dados.table_names FOR EACH ROW WHEN (OLD.tags IS DISTINCT FROM NEW.tags) EXECUTE FUNCTION dados.table_tags_projection();
CREATE FUNCTION dados.column_tags_projection() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,dados,fundacao AS $$
DECLARE parent dados.table_names; assigned bigint;
BEGIN
  parent := (SELECT n FROM dados.table_names n WHERE tenant_id=NEW.tenant_id AND workspace_id=NEW.workspace_id AND catalog_name=NEW.catalog_name AND schema_name=NEW.schema_name AND table_name=NEW.table_name);
  PERFORM pg_advisory_xact_lock(hashtextextended('column-tags/'||NEW.tenant_id||'/'||NEW.workspace_id||'/'||parent.dataset_id,0));
  assigned := (SELECT coalesce(sum(jsonb_array_length(value->'tags')),0) FROM fundacao.object_metadata WHERE tenant_id=NEW.tenant_id AND workspace_id=NEW.workspace_id AND resource_kind='column' AND section='tags' AND resource_id<>parent.dataset_id||'#'||NEW.column_name AND starts_with(resource_id,parent.dataset_id||'#'));
  IF assigned+cardinality(NEW.tags)>1000 THEN RAISE EXCEPTION 'too many column tags' USING ERRCODE='23514'; END IF;
  PERFORM fundacao.merge_tag_labels(NEW.tenant_id,NEW.workspace_id,'column',parent.dataset_id||'#'||NEW.column_name,NEW.tags,parent.created_by);
  RETURN NEW;
END $$;
CREATE TRIGGER column_tags_projection AFTER INSERT OR UPDATE OF tags ON dados.table_column_metadata FOR EACH ROW EXECUTE FUNCTION dados.column_tags_projection();
RESET ROLE;
-- Migrate the columns already written by the first version of S1 to stable identity.
INSERT INTO fundacao.object_metadata(tenant_id,workspace_id,resource_kind,resource_id,section,value,revision,updated_by,updated_at)
  SELECT m.tenant_id,m.workspace_id,m.resource_kind,n.dataset_id||'#'||split_part(m.resource_id,'.',4),m.section,m.value,m.revision,m.updated_by,m.updated_at
  FROM fundacao.object_metadata m JOIN dados.table_names n ON n.tenant_id=m.tenant_id AND n.workspace_id=m.workspace_id AND n.catalog_name=split_part(m.resource_id,'.',1) AND n.schema_name=split_part(m.resource_id,'.',2) AND n.table_name=split_part(m.resource_id,'.',3)
  WHERE m.resource_kind='column' AND m.section='tags' AND position('#' IN m.resource_id)=0 ON CONFLICT DO NOTHING;
DELETE FROM fundacao.object_metadata WHERE resource_kind='column' AND section='tags' AND position('#' IN resource_id)=0;
SELECT fundacao.merge_tag_labels(n.tenant_id,n.workspace_id,'dataset',n.dataset_id,n.tags,n.created_by) FROM dados.table_names n WHERE cardinality(n.tags)>0 AND NOT EXISTS(SELECT 1 FROM fundacao.object_metadata m WHERE m.tenant_id=n.tenant_id AND m.workspace_id=n.workspace_id AND m.resource_kind='dataset' AND m.resource_id=n.dataset_id AND m.section='tags');
SELECT fundacao.merge_tag_labels(c.tenant_id,c.workspace_id,'column',n.dataset_id||'#'||c.column_name,c.tags,n.created_by) FROM dados.table_column_metadata c JOIN dados.table_names n USING(tenant_id,workspace_id,catalog_name,schema_name,table_name) WHERE cardinality(c.tags)>0 AND NOT EXISTS(SELECT 1 FROM fundacao.object_metadata m WHERE m.tenant_id=c.tenant_id AND m.workspace_id=c.workspace_id AND m.resource_kind='column' AND m.resource_id=n.dataset_id||'#'||c.column_name AND m.section='tags');
UPDATE dados.table_names n SET tags=ARRAY(SELECT tag->>'key' FROM jsonb_array_elements(m.value->'tags') tag),metadata_revision=n.metadata_revision+1 FROM fundacao.object_metadata m WHERE m.tenant_id=n.tenant_id AND m.workspace_id=n.workspace_id AND m.resource_kind='dataset' AND m.resource_id=n.dataset_id AND m.section='tags' AND n.tags IS DISTINCT FROM ARRAY(SELECT tag->>'key' FROM jsonb_array_elements(m.value->'tags') tag);
INSERT INTO dados.table_column_metadata(tenant_id,workspace_id,catalog_name,schema_name,table_name,column_name,tags,revision)
  SELECT n.tenant_id,n.workspace_id,n.catalog_name,n.schema_name,n.table_name,split_part(m.resource_id,'#',2),ARRAY(SELECT tag->>'key' FROM jsonb_array_elements(m.value->'tags') tag),m.revision
  FROM fundacao.object_metadata m JOIN dados.table_names n ON n.tenant_id=m.tenant_id AND n.workspace_id=m.workspace_id AND starts_with(m.resource_id,n.dataset_id||'#') WHERE m.resource_kind='column' AND m.section='tags'
  ON CONFLICT(tenant_id,workspace_id,catalog_name,schema_name,table_name,column_name) DO UPDATE SET tags=EXCLUDED.tags,revision=dados.table_column_metadata.revision+1 WHERE dados.table_column_metadata.tags IS DISTINCT FROM EXCLUDED.tags;
