-- CAT-08 (part 3b, review P2-1) invalidates a Clean Room result when a required participant leaves.
-- (b) The database rejects writes to dados.results for cancelled runs, withdrawn assets or missing collaborators.
--     A FOR SHARE lock on the run lasts until commit. Concurrent cancellation waits and then deletes the result.
-- (c) A current or former collaborator can call clean_room_discard_result for a single cancelled run without a tenant argument.
-- (d) clean_room_result_owned identifies results of Clean Room runs in the session tenant. The generic results endpoint
--     hides them. The executor must use the room endpoint, which requires a successful run that has not expired.
SET LOCAL ROLE dados_owner;

CREATE POLICY definer_results_read ON dados.results FOR SELECT TO dados_owner USING (true);
CREATE POLICY definer_results_delete ON dados.results FOR DELETE TO dados_owner USING (true);

CREATE FUNCTION dados.clean_room_result_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ DECLARE rid uuid;
BEGIN
 -- Assignment instead of SELECT ... INTO (the INTO concept guard in migration); the FOR SHARE continues to lock the run line.
 rid := (SELECT u.run_id FROM dados.clean_room_runs u WHERE u.executor_tenant_id = NEW.tenant_id AND u.fundacao_run_id::text = NEW.result_id::text FOR SHARE);
 IF rid IS NOT NULL AND NOT dados.clean_room_run_valid(rid) THEN
  RAISE EXCEPTION 'resultado de clean room recusado: o run não está mais válido' USING ERRCODE = '42501';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION dados.clean_room_result_guard() FROM PUBLIC;
CREATE TRIGGER clean_room_result_guard BEFORE INSERT ON dados.results FOR EACH ROW EXECUTE FUNCTION dados.clean_room_result_guard();

CREATE FUNCTION dados.clean_room_discard_result(p_run uuid) RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ DECLARE me text := nullif(current_setting('app.tenant_id', true), ''); r dados.clean_room_runs; t text; f text; n integer;
BEGIN
 -- A single line read (full line assignment instead of SELECT ... INTO, which the guard refuses).
 r := (SELECT u FROM dados.clean_room_runs u
  WHERE u.run_id = p_run AND u.state = 'canceled' AND u.fundacao_run_id IS NOT NULL AND me IS NOT NULL
   AND EXISTS (SELECT 1 FROM dados.clean_room_collaborators c WHERE c.room_id = u.room_id AND c.tenant_id = me));
 IF r.run_id IS NULL THEN RETURN 0; END IF;
 t := r.executor_tenant_id; f := r.fundacao_run_id;
 DELETE FROM dados.results WHERE tenant_id = t AND result_id::text = f;
 GET DIAGNOSTICS n = ROW_COUNT;
 RETURN n;
END $$;
REVOKE ALL ON FUNCTION dados.clean_room_discard_result(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dados.clean_room_discard_result(uuid) TO datacube_app;

CREATE FUNCTION dados.clean_room_result_owned(p_result text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ SELECT EXISTS (SELECT 1 FROM dados.clean_room_runs u WHERE u.executor_tenant_id = nullif(current_setting('app.tenant_id', true), '') AND u.fundacao_run_id::text = p_result) $$;
REVOKE ALL ON FUNCTION dados.clean_room_result_owned(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dados.clean_room_result_owned(text) TO datacube_app;
RESET ROLE;
