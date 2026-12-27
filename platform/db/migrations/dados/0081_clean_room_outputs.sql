-- CAT-08 (slice 3c): Clean Room run exit tables and 30-day retention (official doc: output-tables).
-- The output is in the tenant EXECUTOR, in the catalog `<sala>_output`, in a new schema per run (`run_<id>`). Read the output the executable (policy in the dataset) and the current room owner
-- (doc: "the owner of the clean room have permission to read and manage the output table by default"; the owner of another tenant reads through the room route, by functions set below,
-- no policy or catalog in his tenant. Other contributors don't even see the list. Not more than 10 tables per run (D6). This table only saves what the dispatcher has published (name, dataset, lines, bytes, digest) to list, audit and delete.
-- The retention uses the run expires_at (30 days): the expiration function is from the scheme owner (final -> expired, the 0078 trigger already reservation) and emits run_output_expired.
-- Assignment instead of SELECT ... INTO (the guard of concepts refuses INTO in migration).
SET LOCAL ROLE dados_owner;

CREATE TABLE dados.clean_room_run_outputs (
 run_id uuid NOT NULL REFERENCES dados.clean_room_runs(run_id),
 table_name text NOT NULL CHECK (table_name ~ '^[a-z][a-z0-9_]{0,39}$'),
 executor_tenant_id fundacao.identifier NOT NULL,
 workspace_id fundacao.identifier NOT NULL,
 catalog_name text NOT NULL,
 schema_name text NOT NULL,
 dataset_id fundacao.identifier NOT NULL,
 row_count bigint NOT NULL CHECK (row_count >= 0),
 -- Columns and the first lines (up to 1000) of output, copied by the dispatcher in the publication: this is what the owner reads through the route of the room. Emptyed in the deletion.
 column_defs jsonb NOT NULL CHECK (jsonb_typeof(column_defs) = 'array'),
 preview jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(preview) = 'array' AND jsonb_array_length(preview) <= 1000),
 -- Byte teto in the database (1 MiB serialized), in addition to the cut of 256 KB from the dispatcher; `preview_truncated` says that the copy is partial (by lines or by bytes).
 preview_truncated boolean NOT NULL DEFAULT false,
 CONSTRAINT clean_room_run_outputs_preview_bytes CHECK (octet_length(preview::text) <= 1048576),
 byte_count bigint NOT NULL CHECK (byte_count >= 0),
 output_digest text NOT NULL CHECK (output_digest ~ '^sha256:[a-f0-9]{64}$'),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 purge_requested_at timestamptz,
 purged_at timestamptz,
 files_cleaned_at timestamptz,
 PRIMARY KEY (run_id, table_name)
);
CREATE INDEX clean_room_run_outputs_purge ON dados.clean_room_run_outputs (executor_tenant_id) WHERE purged_at IS NULL AND purge_requested_at IS NOT NULL;
ALTER TABLE dados.clean_room_run_outputs ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.clean_room_run_outputs FORCE ROW LEVEL SECURITY;
CREATE POLICY definer_outputs_all ON dados.clean_room_run_outputs FOR ALL TO dados_owner USING (true) WITH CHECK (true);
-- Only the tenant executable reads the metadata directly (owner reads by defining functions). No one records directly: the recording is by the function below.
-- The `preview` column (the lines) is NOT read directly by anyone in the app: the policy does not know purge, validity or the executor. The executable reads the lines by clean_room_executor_output_rows.
CREATE POLICY output_read ON dados.clean_room_run_outputs FOR SELECT TO datacube_app USING (executor_tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT (run_id, table_name, executor_tenant_id, workspace_id, catalog_name, schema_name, dataset_id, row_count, column_defs, byte_count, output_digest, created_at, purge_requested_at, purged_at, files_cleaned_at, preview_truncated) ON dados.clean_room_run_outputs TO datacube_app;

-- Log out a dispatcher-published output table in the executable session. Run needs to be active and valid; the 10 table limit is from the database.
-- Workspace is the executor (dispatcher's scope): it is the catalog, schema and rules that delete it.
CREATE FUNCTION dados.clean_room_output_record(p_fundacao_run text, p_workspace text, p_table text, p_catalog text, p_schema text, p_dataset text, p_rows bigint, p_bytes bigint, p_digest text, p_columns jsonb, p_preview jsonb, p_truncated boolean) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ DECLARE me text := nullif(current_setting('app.tenant_id', true), ''); rid uuid; n integer;
BEGIN
 IF nullif(p_workspace, '') IS NULL THEN
  RAISE EXCEPTION 'saída recusada: workspace do executor ausente' USING ERRCODE = '22023';
 END IF;
 rid := (SELECT u.run_id FROM dados.clean_room_runs u WHERE u.executor_tenant_id = me AND u.fundacao_run_id::text = p_fundacao_run AND u.state IN ('queued','running') FOR SHARE);
 IF rid IS NULL OR NOT dados.clean_room_run_valid(rid) THEN
  RAISE EXCEPTION 'saída recusada: o run não está mais válido' USING ERRCODE = '42501';
 END IF;
 n := (SELECT count(*) FROM dados.clean_room_run_outputs o WHERE o.run_id = rid AND o.table_name <> p_table);
 IF n >= 10 THEN
  RAISE EXCEPTION 'saída recusada: no máximo 10 tabelas por run' USING ERRCODE = '54000';
 END IF;
 INSERT INTO dados.clean_room_run_outputs(run_id, table_name, executor_tenant_id, workspace_id, catalog_name, schema_name, dataset_id, row_count, byte_count, output_digest, column_defs, preview, preview_truncated)
 VALUES (rid, p_table, me, p_workspace, p_catalog, p_schema, p_dataset, p_rows, p_bytes, p_digest, p_columns, p_preview, coalesce(p_truncated, false));
END $$;
REVOKE ALL ON FUNCTION dados.clean_room_output_record(text, text, text, text, text, text, bigint, bigint, text, jsonb, jsonb, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dados.clean_room_output_record(text, text, text, text, text, text, bigint, bigint, text, jsonb, jsonb, boolean) TO datacube_app;

-- Reading the current DONO of the room (it may be another tenant). The validity uses the database clock (clock_timestamp), never an instant caller: by direct SQL cannot read after maturity. The tenant comes from the session, never parameter: confers active room, current owner = who calls, run this room, completed, inside the
-- validity and output not yet checked for deletion. Returns only what the output has (list and limited lines); audit is saved by the service in the same transaction.
CREATE FUNCTION dados.clean_room_owner_outputs(p_room uuid, p_run uuid) RETURNS TABLE(table_name text, catalog_name text, schema_name text, row_count bigint, byte_count bigint, output_digest text, created_at timestamptz, expires_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ SELECT o.table_name, o.catalog_name, o.schema_name, o.row_count, o.byte_count, o.output_digest, o.created_at, u.expires_at
   FROM dados.clean_room_run_outputs o
   JOIN dados.clean_room_runs u ON u.run_id = o.run_id
   JOIN dados.clean_rooms r ON r.room_id = u.room_id
   WHERE r.room_id = p_room AND u.run_id = p_run AND r.state = 'active' AND r.owner_tenant_id = nullif(current_setting('app.tenant_id', true), '')
     AND u.state = 'succeeded' AND u.expires_at > clock_timestamp() AND o.purge_requested_at IS NULL AND o.purged_at IS NULL
   ORDER BY o.table_name $$;
REVOKE ALL ON FUNCTION dados.clean_room_owner_outputs(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dados.clean_room_owner_outputs(uuid, uuid) TO datacube_app;

CREATE FUNCTION dados.clean_room_owner_output_rows(p_room uuid, p_run uuid, p_table text, p_offset integer, p_limit integer) RETURNS TABLE(col_defs jsonb, row_data jsonb, total integer, digest text, truncated boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ SELECT o.column_defs,
     coalesce((SELECT jsonb_agg(e.v ORDER BY e.i) FROM jsonb_array_elements(o.preview) WITH ORDINALITY AS e(v, i) WHERE e.i > greatest(p_offset, 0) AND e.i <= greatest(p_offset, 0) + least(greatest(p_limit, 1), 1000)), '[]'::jsonb),
     jsonb_array_length(o.preview), o.output_digest, o.preview_truncated
   FROM dados.clean_room_run_outputs o
   JOIN dados.clean_room_runs u ON u.run_id = o.run_id
   JOIN dados.clean_rooms r ON r.room_id = u.room_id
   WHERE r.room_id = p_room AND u.run_id = p_run AND o.table_name = p_table AND r.state = 'active' AND r.owner_tenant_id = nullif(current_setting('app.tenant_id', true), '')
     AND u.state = 'succeeded' AND u.expires_at > clock_timestamp() AND o.purge_requested_at IS NULL AND o.purged_at IS NULL $$;
REVOKE ALL ON FUNCTION dados.clean_room_owner_output_rows(uuid, uuid, text, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dados.clean_room_owner_output_rows(uuid, uuid, text, integer, integer) TO datacube_app;

-- Lines of the output for EXECUTOR (session tenant), with the same filters of the route: person who executed (`p_subject`, already checked by the route), run completed, within the validity (database clock), active room
-- and exit without purging request. It's the only reading of the `preview` column by the executable.
CREATE FUNCTION dados.clean_room_executor_output_rows(p_room uuid, p_run uuid, p_table text, p_subject text, p_offset integer, p_limit integer) RETURNS TABLE(col_defs jsonb, row_data jsonb, total integer, digest text, truncated boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ SELECT o.column_defs,
     coalesce((SELECT jsonb_agg(e.v ORDER BY e.i) FROM jsonb_array_elements(o.preview) WITH ORDINALITY AS e(v, i) WHERE e.i > greatest(p_offset, 0) AND e.i <= greatest(p_offset, 0) + least(greatest(p_limit, 1), 1000)), '[]'::jsonb),
     jsonb_array_length(o.preview), o.output_digest, o.preview_truncated
   FROM dados.clean_room_run_outputs o
   JOIN dados.clean_room_runs u ON u.run_id = o.run_id
   JOIN dados.clean_rooms r ON r.room_id = u.room_id
   WHERE r.room_id = p_room AND u.run_id = p_run AND o.table_name = p_table AND r.state = 'active'
     AND u.executor_tenant_id = nullif(current_setting('app.tenant_id', true), '') AND o.executor_tenant_id = u.executor_tenant_id AND u.executor_subject_id = p_subject
     AND u.state = 'succeeded' AND u.expires_at > clock_timestamp() AND o.purge_requested_at IS NULL AND o.purged_at IS NULL $$;
REVOKE ALL ON FUNCTION dados.clean_room_executor_output_rows(uuid, uuid, text, text, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dados.clean_room_executor_output_rows(uuid, uuid, text, text, integer, integer) TO datacube_app;

-- Request for deletion of exits from a cancelled run, or all runs from an deleted room, made by who is or was a collaborator of the room (such as discarding the result).
-- The room owner may be another tenant: the physical deletion is from the executor (if it is the same tenant; otherwise, in the office of expiration).
CREATE FUNCTION dados.clean_room_outputs_mark_purge(p_room uuid, p_run uuid) RETURNS TABLE(run_id uuid, executor_tenant_id fundacao.identifier)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ DECLARE me text := nullif(current_setting('app.tenant_id', true), '');
BEGIN
 RETURN QUERY
 WITH marked AS (
  UPDATE dados.clean_room_run_outputs o SET purge_requested_at = coalesce(o.purge_requested_at, clock_timestamp())
  FROM dados.clean_room_runs u JOIN dados.clean_rooms r ON r.room_id = u.room_id
  WHERE o.run_id = u.run_id AND u.room_id = p_room AND (p_run IS NULL OR u.run_id = p_run) AND me IS NOT NULL
   AND (u.state = 'canceled' OR r.deleted_at IS NOT NULL)
   AND EXISTS (SELECT 1 FROM dados.clean_room_collaborators c WHERE c.room_id = u.room_id AND c.tenant_id = me)
  RETURNING o.run_id AS rid, o.executor_tenant_id AS tid
 )
 SELECT DISTINCT m.rid, m.tid FROM marked m;
END $$;
REVOKE ALL ON FUNCTION dados.clean_room_outputs_mark_purge(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dados.clean_room_outputs_mark_purge(uuid, uuid) TO datacube_app;

-- The executable confirms that it deleted the table (dataset, name and policy have already left; copy of lines empties).
CREATE FUNCTION dados.clean_room_output_purged(p_run uuid, p_table text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ UPDATE dados.clean_room_run_outputs SET purged_at = coalesce(purged_at, clock_timestamp()), preview = '[]'::jsonb
   WHERE run_id = p_run AND table_name = p_table AND executor_tenant_id = nullif(current_setting('app.tenant_id', true), '') $$;
REVOKE ALL ON FUNCTION dados.clean_room_output_purged(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dados.clean_room_output_purged(uuid, text) TO datacube_app;

-- Physical files (Polaris and S3) of tables already deleted from the Catalog: who has the storage (dispatcher) deletes and confirms. Who deletes by API only marks the Catalog.
CREATE FUNCTION dados.clean_room_files_pending() RETURNS TABLE(run_id uuid, table_name text, dataset_id fundacao.identifier, workspace_id fundacao.identifier)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ SELECT o.run_id, o.table_name, o.dataset_id, o.workspace_id FROM dados.clean_room_run_outputs o
   WHERE o.executor_tenant_id = nullif(current_setting('app.tenant_id', true), '') AND o.purged_at IS NOT NULL AND o.files_cleaned_at IS NULL ORDER BY o.run_id, o.table_name $$;
REVOKE ALL ON FUNCTION dados.clean_room_files_pending() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dados.clean_room_files_pending() TO datacube_app;

CREATE FUNCTION dados.clean_room_files_cleaned(p_run uuid, p_table text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ UPDATE dados.clean_room_run_outputs SET files_cleaned_at = coalesce(files_cleaned_at, clock_timestamp())
   WHERE run_id = p_run AND table_name = p_table AND purged_at IS NOT NULL AND executor_tenant_id = nullif(current_setting('app.tenant_id', true), '') $$;
REVOKE ALL ON FUNCTION dados.clean_room_files_cleaned(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dados.clean_room_files_cleaned(uuid, text) TO datacube_app;

-- Expiration request: run of the executable (session tenant) already completed and expired. `p_now` can only ATRASAR (valuate the smallest between it and the database clock): never anticipates the maturity.
CREATE FUNCTION dados.clean_room_mark_expired(p_now timestamptz) RETURNS TABLE(run_id uuid)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ WITH due AS (
  SELECT u.run_id FROM dados.clean_room_runs u WHERE u.executor_tenant_id = nullif(current_setting('app.tenant_id', true), '') AND u.state = 'succeeded' AND u.expires_at <= least(p_now, clock_timestamp())
 ), marked AS (
  UPDATE dados.clean_room_run_outputs o SET purge_requested_at = coalesce(o.purge_requested_at, clock_timestamp()) FROM due d WHERE o.run_id = d.run_id RETURNING o.run_id
 )
 SELECT d.run_id FROM due d $$;
REVOKE ALL ON FUNCTION dados.clean_room_mark_expired(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dados.clean_room_mark_expired(timestamptz) TO datacube_app;

-- Runs of the executable with output checked to delete and not yet deleted (canceled or room deleted by another tenant, or defeated).
CREATE FUNCTION dados.clean_room_purge_pending() RETURNS TABLE(run_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ SELECT DISTINCT o.run_id FROM dados.clean_room_run_outputs o
   WHERE o.executor_tenant_id = nullif(current_setting('app.tenant_id', true), '') AND o.purge_requested_at IS NOT NULL AND o.purged_at IS NULL $$;
REVOKE ALL ON FUNCTION dados.clean_room_purge_pending() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dados.clean_room_purge_pending() TO datacube_app;

-- Tenants who have something to delete or expire on `p_now` (the office exhale sweeps around here without reading anyone's data).
CREATE FUNCTION dados.clean_room_tenants_due(p_now timestamptz) RETURNS TABLE(tenant_id fundacao.identifier)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ SELECT DISTINCT u.executor_tenant_id FROM dados.clean_room_runs u WHERE u.state = 'succeeded' AND u.expires_at <= least(p_now, clock_timestamp())
   UNION SELECT DISTINCT o.executor_tenant_id FROM dados.clean_room_run_outputs o WHERE (o.purge_requested_at IS NOT NULL AND o.purged_at IS NULL) OR (o.purged_at IS NOT NULL AND o.files_cleaned_at IS NULL) $$;
-- Returns OUTROS tenants ids: only the system role of the dispatcher job (datacube_system, DATACUBE_SYSTEM_DATABASE_URL connection) executes; the role of the app, which opens the tenant sessions, does not.
REVOKE ALL ON FUNCTION dados.clean_room_tenants_due(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dados.clean_room_tenants_due(timestamptz) TO datacube_system;

-- End of retention: run passes the expired and run_output_expired event exits (one per run). Only with the exits already deleted, physical files included; due to the pay in the database clock. `p_now` (controllable job clock and tests) can only ATRASAR: it is worth the smallest between it and clock_timestamp(), so it does not anticipate or extend anything and only expires what has already won for real.
CREATE FUNCTION dados.clean_room_expire_run(p_run uuid, p_now timestamptz) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ DECLARE me text := nullif(current_setting('app.tenant_id', true), ''); r dados.clean_room_runs;
BEGIN
 r := (SELECT u FROM dados.clean_room_runs u WHERE u.run_id = p_run AND u.executor_tenant_id = me AND u.state = 'succeeded' AND u.expires_at <= least(p_now, clock_timestamp()) FOR UPDATE);
 IF r.run_id IS NULL THEN RETURN false; END IF;
 IF EXISTS (SELECT 1 FROM dados.clean_room_run_outputs o WHERE o.run_id = p_run AND (o.purged_at IS NULL OR o.files_cleaned_at IS NULL)) THEN RETURN false; END IF;
 UPDATE dados.clean_room_runs SET state = 'expired', updated_at = clock_timestamp(), message = 'Saída apagada após 30 dias.' WHERE run_id = p_run;
 INSERT INTO dados.clean_room_events(event_id, room_id, tenant_id, kind, actor_subject_id, target)
 VALUES (gen_random_uuid(), r.room_id, me, 'run_output_expired', NULL, r.notebook_name || '@v' || r.version_no || ':' || r.run_id);
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION dados.clean_room_expire_run(uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dados.clean_room_expire_run(uuid, timestamptz) TO datacube_app;

-- run_finished starts to record, by output table, the count of rows and the digest (prefix). The rest of the function is 0079.
CREATE OR REPLACE FUNCTION dados.clean_room_run_follow() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS
$$ DECLARE target text; note text; dig text;
BEGIN
 IF NEW.state = OLD.state THEN RETURN NEW; END IF;
 target := CASE NEW.state WHEN 'accepted' THEN 'queued' WHEN 'queued' THEN 'queued' WHEN 'succeeded' THEN 'succeeded' WHEN 'canceled' THEN 'canceled' WHEN 'failed' THEN 'failed' WHEN 'expired' THEN 'failed' ELSE 'running' END;
 IF target = 'queued' THEN RETURN NEW; END IF;
 IF target IN ('running','succeeded','failed') THEN
  UPDATE dados.clean_room_runs SET state = 'running', updated_at = clock_timestamp() WHERE executor_tenant_id = NEW.tenant_id AND fundacao_run_id = NEW.run_id AND state = 'queued';
 END IF;
 IF target = 'running' THEN RETURN NEW; END IF;
 IF target = 'succeeded' THEN
  dig := (SELECT a.result_digest FROM fundacao.run_attempts a WHERE a.tenant_id = NEW.tenant_id AND a.workspace_id = NEW.workspace_id AND a.run_id = NEW.run_id AND a.state = 'succeeded' ORDER BY a.finished_at DESC NULLS LAST LIMIT 1);
  note := 'Concluído.';
 ELSIF target = 'failed' THEN
  note := CASE
   WHEN NEW.state = 'expired' OR NEW.failure->>'code' = 'lease_expired' THEN 'Tempo esgotado.'
   WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(NEW.failure->'details', '[]'::jsonb)) d WHERE d->>'field' = 'run.inputs') THEN 'Ativo indisponível ou sem autorização do dono.'
   WHEN NEW.failure->>'code' = 'quota_exceeded' THEN 'Limite de execução excedido.'
   WHEN NEW.failure->>'code' IN ('function_error','invalid_schema') THEN 'Erro no notebook.'
   ELSE 'Falha de infraestrutura.' END;
 ELSE
  note := 'Cancelado.';
 END IF;
 WITH u AS (
  UPDATE dados.clean_room_runs SET state = target, updated_at = clock_timestamp(), finished_at = clock_timestamp(), message = note,
   result_digest = CASE WHEN dig ~ '^sha256:[a-f0-9]{64}$' THEN dig ELSE NULL END
  WHERE executor_tenant_id = NEW.tenant_id AND fundacao_run_id = NEW.run_id AND state IN ('queued','running')
  RETURNING room_id, run_id, notebook_name, version_no, executor_tenant_id, state
 )
 INSERT INTO dados.clean_room_events(event_id, room_id, tenant_id, kind, actor_subject_id, target)
 SELECT gen_random_uuid(), u.room_id, u.executor_tenant_id, CASE u.state WHEN 'canceled' THEN 'run_canceled' ELSE 'run_finished' END, NULL,
  u.notebook_name || '@v' || u.version_no || ':' || u.run_id || CASE WHEN u.state = 'succeeded' THEN coalesce((SELECT ' out=' || string_agg(o.table_name || ':' || o.row_count || ':' || substr(o.output_digest, 8, 16), ',' ORDER BY o.table_name) FROM dados.clean_room_run_outputs o WHERE o.run_id = u.run_id), '') ELSE '' END
 FROM u;
 RETURN NEW;
END $$;
RESET ROLE;
