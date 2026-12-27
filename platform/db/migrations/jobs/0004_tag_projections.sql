SET LOCAL ROLE jobs_owner;
CREATE FUNCTION jobs.tags_projection() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,jobs,fundacao AS $$
BEGIN
  IF TG_OP='INSERT' OR coalesce(NEW.definition->'tags','[]'::jsonb) IS DISTINCT FROM coalesce(OLD.definition->'tags','[]'::jsonb) THEN
    PERFORM fundacao.merge_tag_labels(NEW.tenant_id,NEW.workspace_id,'job',NEW.job_id,ARRAY(SELECT jsonb_array_elements_text(NEW.definition->'tags')),NEW.owner_subject_id);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER job_tags_projection AFTER INSERT OR UPDATE OF definition ON jobs.jobs FOR EACH ROW EXECUTE FUNCTION jobs.tags_projection();
RESET ROLE;
SELECT fundacao.merge_tag_labels(j.tenant_id,j.workspace_id,'job',j.job_id,ARRAY(SELECT jsonb_array_elements_text(j.definition->'tags')),j.owner_subject_id) FROM jobs.jobs j WHERE jsonb_array_length(coalesce(j.definition->'tags','[]'::jsonb))>0 AND NOT EXISTS(SELECT 1 FROM fundacao.object_metadata m WHERE m.tenant_id=j.tenant_id AND m.workspace_id=j.workspace_id AND m.resource_kind='job' AND m.resource_id=j.job_id AND m.section='tags');
UPDATE jobs.jobs j SET definition=jsonb_set(j.definition,'{tags}',(SELECT jsonb_agg(tag->>'key') FROM jsonb_array_elements(m.value->'tags') tag)),revision=j.revision+1 FROM fundacao.object_metadata m WHERE m.tenant_id=j.tenant_id AND m.workspace_id=j.workspace_id AND m.resource_kind='job' AND m.resource_id=j.job_id AND m.section='tags' AND jsonb_array_length(m.value->'tags')>0 AND coalesce(j.definition->'tags','[]'::jsonb) IS DISTINCT FROM (SELECT jsonb_agg(tag->>'key') FROM jsonb_array_elements(m.value->'tags') tag);
