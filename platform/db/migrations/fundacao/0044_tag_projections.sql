-- DAT-101: Ancient arrays are key projections; the shared document preserves values.
SET LOCAL ROLE fundacao_owner;
CREATE OR REPLACE FUNCTION fundacao.valid_asset_tags(value text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE
RETURN coalesce(cardinality(value)<=50 AND (array_ndims(value)=1 OR cardinality(value)=0)
  AND NOT EXISTS(SELECT 1 FROM unnest(value) tag WHERE tag IS NULL OR length(tag) NOT BETWEEN 1 AND 256 OR tag<>btrim(tag) OR tag~'[[:cntrl:]]')
  AND cardinality(value)=(SELECT count(DISTINCT tag) FROM unnest(value) tag),false);

CREATE FUNCTION fundacao.merge_tag_labels(t text,w text,k text,i text,labels text[],actor text) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,fundacao AS $$
DECLARE merged jsonb; prior jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(t||'/'||w||'/'||k||'/'||i||'/tags',0));
  prior := (SELECT value FROM fundacao.object_metadata WHERE tenant_id=t AND workspace_id=w AND resource_kind=k AND resource_id=i AND section='tags');
  merged := (SELECT jsonb_build_object('tags',coalesce(jsonb_agg(tag ORDER BY ord),'[]'::jsonb)) FROM (
    SELECT coalesce((SELECT old FROM jsonb_array_elements(prior->'tags') old WHERE old->>'key'=label),jsonb_build_object('key',label)) tag,ord
      FROM unnest(labels) WITH ORDINALITY a(label,ord)
    UNION ALL SELECT old,10000 FROM jsonb_array_elements(prior->'tags') old WHERE starts_with(old->>'key','system.') AND NOT (old->>'key'=ANY(labels))
  ) tags);
  IF jsonb_array_length(merged->'tags')>50 THEN RAISE EXCEPTION 'too many tags' USING ERRCODE='23514'; END IF;
  IF prior IS DISTINCT FROM merged THEN
    INSERT INTO fundacao.object_metadata(tenant_id,workspace_id,resource_kind,resource_id,section,value,revision,updated_by)
      VALUES(t,w,k,i,'tags',merged,2,actor)
      ON CONFLICT(tenant_id,workspace_id,resource_kind,resource_id,section) DO UPDATE SET value=EXCLUDED.value,revision=fundacao.object_metadata.revision+1,updated_by=EXCLUDED.updated_by,updated_at=clock_timestamp();
  END IF;
END $$;
REVOKE ALL ON FUNCTION fundacao.merge_tag_labels(text,text,text,text,text[],text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fundacao.merge_tag_labels(text,text,text,text,text[],text) TO datacube_app;

CREATE FUNCTION fundacao.asset_tags_projection() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,fundacao AS $$
BEGIN
  PERFORM fundacao.merge_tag_labels(NEW.tenant_id,NEW.workspace_id,NEW.kind,NEW.asset_id,NEW.tags,NEW.owner_subject_id);
  RETURN NEW;
END $$;
CREATE TRIGGER asset_tags_projection AFTER UPDATE OF tags ON fundacao.assets FOR EACH ROW WHEN (OLD.tags IS DISTINCT FROM NEW.tags) EXECUTE FUNCTION fundacao.asset_tags_projection();
RESET ROLE;
-- The first S1 recorded public aliases. Conflict: the last writing prevails; revision advances.
INSERT INTO fundacao.object_metadata(tenant_id,workspace_id,resource_kind,resource_id,section,value,revision,updated_by,updated_at)
  SELECT tenant_id,workspace_id,CASE resource_kind WHEN 'dashboard' THEN 'app' ELSE 'compute_pool' END,resource_id,section,value,revision,updated_by,updated_at
  FROM fundacao.object_metadata WHERE resource_kind IN ('dashboard','compute')
  ON CONFLICT(tenant_id,workspace_id,resource_kind,resource_id,section) DO UPDATE SET
    value=CASE WHEN EXCLUDED.updated_at>fundacao.object_metadata.updated_at THEN EXCLUDED.value ELSE fundacao.object_metadata.value END,
    revision=GREATEST(EXCLUDED.revision,fundacao.object_metadata.revision)+1,
    updated_by=CASE WHEN EXCLUDED.updated_at>fundacao.object_metadata.updated_at THEN EXCLUDED.updated_by ELSE fundacao.object_metadata.updated_by END,
    updated_at=GREATEST(EXCLUDED.updated_at,fundacao.object_metadata.updated_at);
DELETE FROM fundacao.object_metadata WHERE resource_kind IN ('dashboard','compute');
SELECT fundacao.merge_tag_labels(a.tenant_id,a.workspace_id,a.kind,a.asset_id,a.tags,a.owner_subject_id) FROM fundacao.assets a WHERE cardinality(a.tags)>0 AND NOT EXISTS(SELECT 1 FROM fundacao.object_metadata m WHERE m.tenant_id=a.tenant_id AND m.workspace_id=a.workspace_id AND m.resource_kind=a.kind AND m.resource_id=a.asset_id AND m.section='tags');
UPDATE fundacao.assets a SET tags=ARRAY(SELECT tag->>'key' FROM jsonb_array_elements(m.value->'tags') tag),revision=a.revision+1,updated_at=clock_timestamp() FROM fundacao.object_metadata m WHERE m.tenant_id=a.tenant_id AND m.workspace_id=a.workspace_id AND m.resource_kind=a.kind AND m.resource_id=a.asset_id AND m.section='tags' AND a.tags IS DISTINCT FROM ARRAY(SELECT tag->>'key' FROM jsonb_array_elements(m.value->'tags') tag);
