-- It also serializes the admission of the old API during the upgrade of the runtime of databases.
SET LOCAL ROLE fundacao_owner;
CREATE FUNCTION fundacao.guard_database_runtime_admission() RETURNS trigger
 LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,fundacao AS $$
BEGIN
 IF NEW.spec->'runtime'->>'id'='database-python' AND NEW.spec->'runtime'->>'version'='1' THEN
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('database-runtime:'||NEW.tenant_id||':'||NEW.workspace_id,0));
  IF EXISTS (
   SELECT 1 FROM fundacao.engines e
   WHERE e.tenant_id=NEW.tenant_id AND e.workspace_id=NEW.workspace_id AND e.engine_id=NEW.engine_id
    AND e.capabilities->>'runtimeDigest' IS DISTINCT FROM NEW.spec->>'runtimeDigest'
  ) THEN
   RAISE EXCEPTION 'runtime database-python@1 mudou antes da admissão' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER guard_database_runtime_admission BEFORE INSERT ON fundacao.runs
 FOR EACH ROW EXECUTE FUNCTION fundacao.guard_database_runtime_admission();
REVOKE ALL ON FUNCTION fundacao.guard_database_runtime_admission() FROM PUBLIC;
RESET ROLE;
