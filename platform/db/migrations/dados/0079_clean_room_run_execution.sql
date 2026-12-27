-- CAT-08 (slice 3b): actual execution of the Clean Room run. The run starts to have a run of fundacao.runs (fundacao_run_id) in the tenant executor; the state of
-- this run accompanies that of that one by a trigger (also for other collaborators, who only read). Message and digest of the result get run.
-- P3 of revision 3rd: clean_room_cancel_runs saves the run_canceled event within the function itself, accepts fixed list only motive and each scope only applies
-- after the action that justifies it (active deleted, notebook deleted, deleted room, employee output); Tenant can't reach any more of the other people's notebook runs.
SET LOCAL ROLE dados_owner;

ALTER TABLE dados.clean_room_runs ADD COLUMN message text CHECK (message IS NULL OR char_length(message) BETWEEN 1 AND 200);
ALTER TABLE dados.clean_room_runs ADD COLUMN result_digest text CHECK (result_digest IS NULL OR result_digest ~ '^sha256:[a-f0-9]{64}$');
CREATE UNIQUE INDEX clean_room_runs_fundacao ON dados.clean_room_runs (executor_tenant_id, fundacao_run_id) WHERE fundacao_run_id IS NOT NULL;
GRANT UPDATE (message, result_digest) ON dados.clean_room_runs TO datacube_app;

-- Cancellation: New subscription (who acted enters the event). The old function exits.
DROP FUNCTION dados.clean_room_cancel_runs(uuid, text, uuid, text);
CREATE POLICY definer_events_write ON dados.clean_room_events FOR INSERT TO dados_owner WITH CHECK (true);
-- Scopes, always on the room and the session tenant:
--  'run' the executor or the room owner cancels a run (p_id = run);
--  'tenant' who leaves the room (no longer active or notebooks in it, and not owner): runs of it as an executor or with its assets;
--  'asset' the asset owner has already removed it (p_id = active; the line no longer exists);
--  notebook the notebook has already been deleted (p_id = notebook; line no longer exists);
--  Room the owner has already erased the room.
-- Cancel queued and running, record the run_canceled event (one per run) and return the runs to the caller audit.
CREATE FUNCTION dados.clean_room_cancel_runs(p_room uuid, p_scope text, p_id uuid, p_reason text, p_actor text)
RETURNS TABLE(run_id uuid, notebook_name text, version_no integer, fundacao_run_id fundacao.identifier, executor_tenant_id fundacao.identifier)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ DECLARE me text := nullif(current_setting('app.tenant_id', true), '');
BEGIN
 IF p_reason NOT IN ('canceled_by_request','collaborator_left','asset_removed','notebook_removed','room_deleted') THEN
  RAISE EXCEPTION 'motivo de cancelamento inválido' USING ERRCODE = '22023';
 END IF;
 RETURN QUERY
 WITH done AS (
  UPDATE dados.clean_room_runs r SET state = 'canceled', finished_at = clock_timestamp(), updated_at = clock_timestamp(), cancel_reason = p_reason
  WHERE r.room_id = p_room AND r.state IN ('queued','running') AND CASE p_scope
   WHEN 'run' THEN r.run_id = p_id AND p_reason = 'canceled_by_request' AND dados.clean_room_active(p_room) AND (r.executor_tenant_id = me OR dados.clean_room_owner(p_room))
   WHEN 'tenant' THEN p_reason = 'collaborator_left' AND dados.clean_room_active(p_room) AND NOT dados.clean_room_owner(p_room)
    AND NOT EXISTS (SELECT 1 FROM dados.clean_room_assets a WHERE a.room_id = p_room AND a.tenant_id = me)
    AND NOT EXISTS (SELECT 1 FROM dados.clean_room_notebooks n WHERE n.room_id = p_room AND n.author_tenant_id = me)
    AND (r.executor_tenant_id = me OR EXISTS (SELECT 1 FROM dados.clean_room_run_assets ra WHERE ra.run_id = r.run_id AND ra.owner_tenant_id = me))
   WHEN 'asset' THEN p_reason = 'asset_removed' AND dados.clean_room_active(p_room) AND NOT EXISTS (SELECT 1 FROM dados.clean_room_assets a WHERE a.room_id = p_room AND a.asset_id = p_id)
    AND EXISTS (SELECT 1 FROM dados.clean_room_run_assets ra WHERE ra.run_id = r.run_id AND ra.asset_id = p_id AND ra.owner_tenant_id = me)
   WHEN 'notebook' THEN p_reason = 'notebook_removed' AND dados.clean_room_active(p_room) AND r.notebook_id = p_id AND NOT EXISTS (SELECT 1 FROM dados.clean_room_notebooks n WHERE n.room_id = p_room AND n.notebook_id = p_id)
   WHEN 'room' THEN p_reason = 'room_deleted' AND dados.clean_room_owner(p_room) AND EXISTS (SELECT 1 FROM dados.clean_rooms c WHERE c.room_id = p_room AND c.deleted_at IS NOT NULL)
   ELSE false END
  RETURNING r.run_id, r.notebook_name, r.version_no, r.fundacao_run_id, r.executor_tenant_id
 ), ev AS (
  INSERT INTO dados.clean_room_events(event_id, room_id, tenant_id, kind, actor_subject_id, target)
  SELECT gen_random_uuid(), p_room, me, 'run_canceled', nullif(p_actor, ''), d.notebook_name || '@v' || d.version_no || ':' || d.run_id FROM done d
 )
 SELECT d.run_id, d.notebook_name, d.version_no, d.fundacao_run_id, d.executor_tenant_id FROM done d;
END $$;
REVOKE ALL ON FUNCTION dados.clean_room_cancel_runs(uuid, text, uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dados.clean_room_cancel_runs(uuid, text, uuid, text, text) TO datacube_app;

-- Reconference before running (dispatcher, in the executable session): run is still active; the room and the executable are still active; the version continues the current
-- notebook (even digest) and APROVADA now by active employees of now; and each fixed asset continues in the room, with the owner still active collaborator.
CREATE FUNCTION dados.clean_room_run_valid(p_run uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ SELECT EXISTS (
  SELECT 1 FROM dados.clean_room_runs u
  JOIN dados.clean_rooms r ON r.room_id = u.room_id AND r.deleted_at IS NULL
  JOIN dados.clean_room_notebooks n ON n.room_id = u.room_id AND n.notebook_id = u.notebook_id AND n.current_version = u.version_no AND n.name = u.notebook_name
  JOIN dados.clean_room_notebook_versions v ON v.room_id = n.room_id AND v.notebook_id = n.notebook_id AND v.version_no = n.current_version AND v.content_digest = u.content_digest
  WHERE u.run_id = p_run AND u.state IN ('queued','running') AND u.executor_tenant_id = nullif(current_setting('app.tenant_id', true), '') AND v.executor_tenant_id = u.executor_tenant_id
   AND dados.clean_room_active(u.room_id)
   AND NOT EXISTS (SELECT 1 FROM dados.clean_room_collaborators c WHERE c.room_id = u.room_id AND c.state = 'active' AND (SELECT rv.decision FROM dados.clean_room_notebook_reviews rv WHERE rv.room_id = u.room_id AND rv.notebook_id = u.notebook_id AND rv.version_no = v.version_no AND rv.tenant_id = c.tenant_id ORDER BY rv.review_no DESC LIMIT 1) = 'reject')
   AND NOT EXISTS (SELECT 1 FROM dados.clean_room_collaborators c WHERE c.room_id = u.room_id AND c.state = 'active' AND c.tenant_id <> n.author_tenant_id AND coalesce((SELECT rv.decision FROM dados.clean_room_notebook_reviews rv WHERE rv.room_id = u.room_id AND rv.notebook_id = u.notebook_id AND rv.version_no = v.version_no AND rv.tenant_id = c.tenant_id ORDER BY rv.review_no DESC LIMIT 1), '') <> 'approve')
   AND NOT EXISTS (SELECT 1 FROM dados.clean_room_run_assets ra WHERE ra.run_id = u.run_id AND NOT EXISTS (
    SELECT 1 FROM dados.clean_room_assets a JOIN dados.clean_room_collaborators c ON c.room_id = a.room_id AND c.tenant_id = a.tenant_id AND c.state = 'active'
    WHERE a.room_id = ra.room_id AND a.asset_id = ra.asset_id AND a.tenant_id = ra.owner_tenant_id))
 ) $$;
REVOKE ALL ON FUNCTION dados.clean_room_run_valid(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dados.clean_room_run_valid(uuid) TO datacube_app;

-- Follow-up: When the fundacao.runs run changes status, the clean room run changes together, in the same transaction (the dispatcher run, in the tenant executable).
-- queued/accepted = queued; preparing, running, committing and cancel_requested = running; end = succeeded, cancelled or failed (expired run turns failed).
-- Fixed message by type of failure (never the text of the engine: other collaborators see the run and the text could load data value from another tenant).
CREATE FUNCTION dados.clean_room_run_follow() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS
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
 -- End of run: the audit event of the clean room (run_finished; run_canceled when the real run was cancelled from the outside) without human actor: who acted was the service.
 WITH u AS (
  UPDATE dados.clean_room_runs SET state = target, updated_at = clock_timestamp(), finished_at = clock_timestamp(), message = note,
   result_digest = CASE WHEN dig ~ '^sha256:[a-f0-9]{64}$' THEN dig ELSE NULL END
  WHERE executor_tenant_id = NEW.tenant_id AND fundacao_run_id = NEW.run_id AND state IN ('queued','running')
  RETURNING room_id, run_id, notebook_name, version_no, executor_tenant_id, state
 )
 INSERT INTO dados.clean_room_events(event_id, room_id, tenant_id, kind, actor_subject_id, target)
 SELECT gen_random_uuid(), u.room_id, u.executor_tenant_id, CASE u.state WHEN 'canceled' THEN 'run_canceled' ELSE 'run_finished' END, NULL, u.notebook_name || '@v' || u.version_no || ':' || u.run_id FROM u;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION dados.clean_room_run_follow() FROM PUBLIC;
GRANT USAGE ON SCHEMA dados TO fundacao_owner;
GRANT EXECUTE ON FUNCTION dados.clean_room_run_follow() TO fundacao_owner;
RESET ROLE;
SET LOCAL ROLE fundacao_owner;
CREATE TRIGGER clean_room_run_follow AFTER UPDATE OF state ON fundacao.runs FOR EACH ROW EXECUTE FUNCTION dados.clean_room_run_follow();
RESET ROLE;
