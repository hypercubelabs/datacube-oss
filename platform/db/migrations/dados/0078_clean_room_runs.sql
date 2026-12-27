-- CAT-08 (slice 3a): admission of the run from an approved Clean Room notebook and fixed assets. Nothing executes here (execution on 3b, outputs on 3c).
-- The run is from the tenant EXECUTOR (his person asks, the system service system-clean-room runs by delegation, as delegatedSubjectId in fundacao.runs).
-- fundacao_run_id is null in this slice: the connection with fundacao.runs is born when the run is submitted (3b).
-- Data from other tenants will be read in 3b by the role of the app in the asset owner session, only from the closed list in clean_room_run_assets.
-- Against leaking are only valid for approval of all, limits and audit, as in Databricks. The output is NOT anonymized or filtered by this layer.
-- Output (official doc output-tables): Standard read only of the executable; no "shared output"; 30-day retention (expires_at); up to 10 output tables per run ( 3c limit).
-- The other active employees see run (state, version, executable, validity), never fixed assets or output.
SET LOCAL ROLE dados_owner;

ALTER TABLE dados.clean_room_events DROP CONSTRAINT clean_room_events_kind_check;
ALTER TABLE dados.clean_room_events ADD CONSTRAINT clean_room_events_kind_check CHECK (kind IN ('room_created','collaborator_invited','collaborator_accepted','asset_added','asset_revised','asset_removed','collaborator_declined','collaborator_left','owner_changed','room_deleted','room_expired','notebook_added','version_created','review_submitted','notebook_removed','auto_approval_changed','run_started','run_finished','run_canceled','run_output_expired'));

CREATE TABLE dados.clean_room_runs (
 run_id uuid NOT NULL PRIMARY KEY,
 room_id uuid NOT NULL REFERENCES dados.clean_rooms(room_id),
 notebook_id uuid NOT NULL,
 notebook_name text NOT NULL,
 version_no integer NOT NULL CHECK (version_no BETWEEN 1 AND 10),
 content_digest text NOT NULL CHECK (content_digest ~ '^sha256:[a-f0-9]{64}$'),
 executor_tenant_id fundacao.identifier NOT NULL,
 executor_subject_id fundacao.identifier NOT NULL,
 service_subject_id text NOT NULL DEFAULT 'system-clean-room' CHECK (service_subject_id = 'system-clean-room'),
 fundacao_run_id fundacao.identifier,
 state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','running','succeeded','failed','canceled','expired')),
 expires_at timestamptz NOT NULL DEFAULT clock_timestamp() + interval '30 days',
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 finished_at timestamptz,
 cancel_reason text CHECK (cancel_reason IS NULL OR char_length(cancel_reason) BETWEEN 1 AND 200)
);
-- A run active by notebook.
CREATE UNIQUE INDEX clean_room_run_active ON dados.clean_room_runs (room_id, notebook_id) WHERE state IN ('queued','running');
CREATE INDEX clean_room_runs_room ON dados.clean_room_runs (room_id, created_at DESC, run_id);

CREATE TABLE dados.clean_room_run_assets (
 run_id uuid NOT NULL REFERENCES dados.clean_room_runs(run_id),
 asset_id uuid NOT NULL,
 room_id uuid NOT NULL,
 executor_tenant_id fundacao.identifier NOT NULL,
 owner_tenant_id fundacao.identifier NOT NULL,
 workspace_id fundacao.identifier NOT NULL,
 dataset_id fundacao.identifier NOT NULL,
 snapshot_id fundacao.identifier NOT NULL,
 alias text NOT NULL CHECK (alias ~ '^[a-z][a-z0-9_]{0,62}$'),
 columns jsonb NOT NULL CHECK (jsonb_typeof(columns) = 'array' AND jsonb_array_length(columns) BETWEEN 1 AND 1000),
 partition_column text,
 partition_value text,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY (run_id, asset_id),
 CHECK ((partition_column IS NULL) = (partition_value IS NULL))
);
CREATE UNIQUE INDEX clean_room_run_asset_alias ON dados.clean_room_run_assets (run_id, owner_tenant_id, alias);

-- Fixed assets are immutable, even for the scheme owner.
CREATE FUNCTION dados.clean_room_run_asset_immutable() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS
$$ BEGIN RAISE EXCEPTION 'ativos fixados do run são imutáveis' USING ERRCODE = '42501'; END $$;
CREATE TRIGGER clean_room_run_asset_frozen BEFORE UPDATE OR DELETE ON dados.clean_room_run_assets FOR EACH ROW EXECUTE FUNCTION dados.clean_room_run_asset_immutable();

-- Valid state transitions: Queued -> running/canceled and running -> succeeded/failed/canceled. Final state does not return.
-- Expiration (end -> expired) is only from the scheme owner, by its own function (retention of 3c); the app does not do it.
CREATE FUNCTION dados.clean_room_run_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS
$$ BEGIN
 IF NEW.state = OLD.state THEN RETURN NEW; END IF;
 IF (OLD.state = 'queued' AND NEW.state IN ('running','canceled'))
  OR (OLD.state = 'running' AND NEW.state IN ('succeeded','failed','canceled'))
  OR (OLD.state IN ('succeeded','failed','canceled') AND NEW.state = 'expired' AND current_user = 'dados_owner') THEN RETURN NEW; END IF;
 RAISE EXCEPTION 'transição de estado do run inválida' USING ERRCODE = '42501';
END $$;
CREATE TRIGGER clean_room_run_state BEFORE UPDATE ON dados.clean_room_runs FOR EACH ROW EXECUTE FUNCTION dados.clean_room_run_guard();

-- Neither TRUNCATE nor DELETE run, even for the scheme owner (historical and audit).
CREATE FUNCTION dados.clean_room_run_no_wipe() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS
$$ BEGIN RAISE EXCEPTION 'runs e ativos fixados não são apagados' USING ERRCODE = '42501'; END $$;
CREATE TRIGGER clean_room_runs_no_delete BEFORE DELETE ON dados.clean_room_runs FOR EACH ROW EXECUTE FUNCTION dados.clean_room_run_no_wipe();
CREATE TRIGGER clean_room_runs_no_truncate BEFORE TRUNCATE ON dados.clean_room_runs FOR EACH STATEMENT EXECUTE FUNCTION dados.clean_room_run_no_wipe();
CREATE TRIGGER clean_room_run_assets_no_truncate BEFORE TRUNCATE ON dados.clean_room_run_assets FOR EACH STATEMENT EXECUTE FUNCTION dados.clean_room_run_no_wipe();

-- Actives from the room with the current snapshot of each source, for the EXECUTOR of the current version of the notebook (session tenant). Only the setting function below the flame.
-- Zero dataset_id = source table is gone. Dataset exits table_names from the tenant DONO of the asset (never from another tenant with the same name).
CREATE FUNCTION dados.clean_room_run_pinned(p_room uuid, p_notebook uuid)
RETURNS TABLE(asset_id uuid, owner_tenant_id fundacao.identifier, workspace_id fundacao.identifier, alias text, columns jsonb, partition_column text, partition_value text, dataset_id fundacao.identifier, snapshot_id fundacao.identifier)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ SELECT a.asset_id, a.tenant_id, a.workspace_id, a.alias, a.columns, s.partition_column, s.partition_value, d.dataset_id, d.snapshot_id
 FROM dados.clean_rooms r
 JOIN dados.clean_room_notebooks n ON n.room_id = r.room_id
 JOIN dados.clean_room_notebook_versions v ON v.room_id = n.room_id AND v.notebook_id = n.notebook_id AND v.version_no = n.current_version
 JOIN dados.clean_room_assets a ON a.room_id = r.room_id
 JOIN dados.clean_room_asset_sources s ON s.room_id = a.room_id AND s.asset_id = a.asset_id
 LEFT JOIN dados.table_names t ON t.tenant_id = a.tenant_id AND t.workspace_id = a.workspace_id AND t.catalog_name = s.catalog_name AND t.schema_name = s.schema_name AND t.table_name = s.table_name
 LEFT JOIN LATERAL (SELECT x.dataset_id, x.snapshot_id FROM dados.datasets x WHERE x.tenant_id = t.tenant_id AND x.workspace_id = t.workspace_id AND x.dataset_id = t.dataset_id ORDER BY x.version_no DESC LIMIT 1) d ON true
 WHERE r.room_id = p_room AND r.deleted_at IS NULL AND n.notebook_id = p_notebook
  AND v.executor_tenant_id = nullif(current_setting('app.tenant_id', true), '')
  AND dados.clean_room_active(p_room)
 ORDER BY a.tenant_id, a.alias $$;
REVOKE ALL ON FUNCTION dados.clean_room_run_pinned(uuid, uuid) FROM PUBLIC;

-- Admission: Record the fixed assets of a newly created run queued (the app does NOT insert in clean_room_run_assets). Deep defense: Checks here again that run is from the executor,
-- that the version and digest are current ones of the notebook and that the version is now APROVADA (active collaborators of now; the author does not approve; rejection of any active block).
-- Returns how many assets have no more tabela/snapshot; with some, record nothing and the caller undoes the transaction (409).
CREATE FUNCTION dados.clean_room_run_pin(p_room uuid, p_notebook uuid, p_run uuid) RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ DECLARE unresolved integer;
BEGIN
 IF NOT EXISTS (
  SELECT 1 FROM dados.clean_room_runs u
  JOIN dados.clean_rooms r ON r.room_id = u.room_id AND r.deleted_at IS NULL
  JOIN dados.clean_room_notebooks n ON n.room_id = u.room_id AND n.notebook_id = u.notebook_id AND n.current_version = u.version_no AND n.name = u.notebook_name
  JOIN dados.clean_room_notebook_versions v ON v.room_id = n.room_id AND v.notebook_id = n.notebook_id AND v.version_no = n.current_version AND v.content_digest = u.content_digest
  WHERE u.run_id = p_run AND u.room_id = p_room AND u.notebook_id = p_notebook AND u.state = 'queued'
   AND u.executor_tenant_id = nullif(current_setting('app.tenant_id', true), '') AND v.executor_tenant_id = u.executor_tenant_id
   AND dados.clean_room_active(p_room)
   AND NOT EXISTS (SELECT 1 FROM dados.clean_room_run_assets x WHERE x.run_id = p_run)
   AND NOT EXISTS (SELECT 1 FROM dados.clean_room_collaborators c WHERE c.room_id = p_room AND c.state = 'active' AND (SELECT rv.decision FROM dados.clean_room_notebook_reviews rv WHERE rv.room_id = p_room AND rv.notebook_id = p_notebook AND rv.version_no = v.version_no AND rv.tenant_id = c.tenant_id ORDER BY rv.review_no DESC LIMIT 1) = 'reject')
   AND NOT EXISTS (SELECT 1 FROM dados.clean_room_collaborators c WHERE c.room_id = p_room AND c.state = 'active' AND c.tenant_id <> n.author_tenant_id AND coalesce((SELECT rv.decision FROM dados.clean_room_notebook_reviews rv WHERE rv.room_id = p_room AND rv.notebook_id = p_notebook AND rv.version_no = v.version_no AND rv.tenant_id = c.tenant_id ORDER BY rv.review_no DESC LIMIT 1), '') <> 'approve')
 ) THEN RAISE EXCEPTION 'run não admissível para fixar ativos' USING ERRCODE = '42501'; END IF;
 SELECT count(*) INTO unresolved FROM dados.clean_room_run_pinned(p_room, p_notebook) p WHERE p.dataset_id IS NULL OR p.snapshot_id IS NULL;
 IF unresolved > 0 THEN RETURN unresolved; END IF;
 INSERT INTO dados.clean_room_run_assets(run_id, asset_id, room_id, executor_tenant_id, owner_tenant_id, workspace_id, dataset_id, snapshot_id, alias, columns, partition_column, partition_value)
  SELECT p_run, p.asset_id, p_room, nullif(current_setting('app.tenant_id', true), ''), p.owner_tenant_id, p.workspace_id, p.dataset_id, p.snapshot_id, p.alias, p.columns, p.partition_column, p.partition_value
  FROM dados.clean_room_run_pinned(p_room, p_notebook) p;
 RETURN 0;
END $$;
REVOKE ALL ON FUNCTION dados.clean_room_run_pin(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dados.clean_room_run_pin(uuid, uuid, uuid) TO datacube_app;

-- Order and cascade cancelation, like scheme owner (the RLS app only lets the executable move on run). Scopes, always on the session room and tenant:
--  run the executor or owner of the room cancels a run; tenant who leaves the room (runs of it, with his or his notebook assets); 'asset' the owner removes an asset; 'room' the owner deletes the room (all).
-- Cancel queued and running and return the runs for the caller to register the run_canceled event with motive.
CREATE FUNCTION dados.clean_room_cancel_runs(p_room uuid, p_scope text, p_id uuid, p_reason text)
RETURNS TABLE(run_id uuid, notebook_name text, version_no integer)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ UPDATE dados.clean_room_runs r SET state = 'canceled', finished_at = clock_timestamp(), updated_at = clock_timestamp(), cancel_reason = p_reason
 WHERE r.room_id = p_room AND r.state IN ('queued','running') AND CASE p_scope
  WHEN 'run' THEN r.run_id = p_id AND dados.clean_room_active(p_room) AND (r.executor_tenant_id = nullif(current_setting('app.tenant_id', true), '') OR dados.clean_room_owner(p_room))
  WHEN 'tenant' THEN dados.clean_room_active(p_room) AND (r.executor_tenant_id = nullif(current_setting('app.tenant_id', true), '')
   OR EXISTS (SELECT 1 FROM dados.clean_room_run_assets ra WHERE ra.run_id = r.run_id AND ra.owner_tenant_id = nullif(current_setting('app.tenant_id', true), ''))
   OR EXISTS (SELECT 1 FROM dados.clean_room_notebooks n WHERE n.room_id = r.room_id AND n.notebook_id = r.notebook_id AND n.author_tenant_id = nullif(current_setting('app.tenant_id', true), '')))
  WHEN 'asset' THEN dados.clean_room_active(p_room) AND EXISTS (SELECT 1 FROM dados.clean_room_run_assets ra WHERE ra.run_id = r.run_id AND ra.asset_id = p_id AND ra.owner_tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WHEN 'room' THEN dados.clean_room_owner(p_room)
  ELSE false END
 RETURNING r.run_id, r.notebook_name, r.version_no $$;
REVOKE ALL ON FUNCTION dados.clean_room_cancel_runs(uuid, text, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dados.clean_room_cancel_runs(uuid, text, uuid, text) TO datacube_app;

-- The layout owner reads it for the above function only.
CREATE POLICY definer_pin ON dados.clean_room_assets FOR SELECT TO dados_owner USING (true);
CREATE POLICY definer_pin ON dados.clean_room_asset_sources FOR SELECT TO dados_owner USING (true);
CREATE POLICY definer_pin ON dados.table_names FOR SELECT TO dados_owner USING (true);
CREATE POLICY definer_pin ON dados.datasets FOR SELECT TO dados_owner USING (true);

ALTER TABLE dados.clean_room_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.clean_room_runs FORCE ROW LEVEL SECURITY;
ALTER TABLE dados.clean_room_run_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.clean_room_run_assets FORCE ROW LEVEL SECURITY;
CREATE POLICY definer_runs_read ON dados.clean_room_runs FOR SELECT TO dados_owner USING (true);
CREATE POLICY definer_runs_change ON dados.clean_room_runs FOR UPDATE TO dados_owner USING (true) WITH CHECK (true);
CREATE POLICY definer_run_assets_read ON dados.clean_room_run_assets FOR SELECT TO dados_owner USING (true);
-- Only the fixing function saves fixed assets (the app does not have INSERT on them).
CREATE POLICY definer_run_assets_pin ON dados.clean_room_run_assets FOR INSERT TO dados_owner WITH CHECK (true);
-- Every active contributor sees the run (state, version, executable); only the executable creates it and changes it.
CREATE POLICY run_read ON dados.clean_room_runs FOR SELECT TO datacube_app USING (dados.clean_room_active(room_id));
CREATE POLICY run_create ON dados.clean_room_runs FOR INSERT TO datacube_app
 WITH CHECK (executor_tenant_id = nullif(current_setting('app.tenant_id', true), '') AND dados.clean_room_active(room_id) AND state = 'queued');
CREATE POLICY run_change ON dados.clean_room_runs FOR UPDATE TO datacube_app
 USING (executor_tenant_id = nullif(current_setting('app.tenant_id', true), ''))
 WITH CHECK (executor_tenant_id = nullif(current_setting('app.tenant_id', true), ''));
-- The assets fixed are only from the executor's tenant.
CREATE POLICY run_asset_read ON dados.clean_room_run_assets FOR SELECT TO datacube_app USING (executor_tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT ON dados.clean_room_runs TO datacube_app;
GRANT SELECT ON dados.clean_room_run_assets TO datacube_app;
GRANT UPDATE (state, updated_at, finished_at, fundacao_run_id) ON dados.clean_room_runs TO datacube_app;
RESET ROLE;
