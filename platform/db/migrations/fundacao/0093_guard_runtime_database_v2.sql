-- DAT-248 (slice 6): the runtime of databases wins revision 3 (Snowflake and BigQuery libraries). The guard of 0084 serialized only the admission
-- of revision 1 during the upgrade; now also covers the 2, by the same rule: while the registered engine has another digest, the admission of a run
-- in a previous revision is refused. 0084 does not change; the function is reset here.
SET LOCAL ROLE fundacao_owner;
CREATE OR REPLACE FUNCTION fundacao.guard_database_runtime_admission() RETURNS trigger
 LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,fundacao AS $$
BEGIN
 IF NEW.spec->'runtime'->>'id'='database-python' AND NEW.spec->'runtime'->>'version' IN ('1','2') THEN
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('database-runtime:'||NEW.tenant_id||':'||NEW.workspace_id,0));
  IF EXISTS (
   SELECT 1 FROM fundacao.engines e
   WHERE e.tenant_id=NEW.tenant_id AND e.workspace_id=NEW.workspace_id AND e.engine_id=NEW.engine_id
    AND e.capabilities->>'runtimeDigest' IS DISTINCT FROM NEW.spec->>'runtimeDigest'
  ) THEN
   RAISE EXCEPTION 'runtime database-python@% mudou antes da admissão', NEW.spec->'runtime'->>'version' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION fundacao.guard_database_runtime_admission() FROM PUBLIC;
RESET ROLE;
