-- DAT-248 / ADR-28 item 7 (part A) identifies a Clean Room participant by (tenant_id, workspace_id).
-- Two workspaces in one account have separate invitations, assets, notebooks, reviews, runs and outputs.
-- dados.cr_me requires the session tenant and, for every request, the matching workspace. Workers without
-- app.workspace_id still use the tenant. The dispatcher passes both IDs explicitly for runs and assets.
-- Between different tenants nothing changes: the pair only adds workspace to the same comparison. Invitation by identifier: the identifier starts naming a workspace (the directory
-- wins workspace_id); already registered identifiers are in the workspace `default` of the tenant. The guest only accepts by the invited workspace.
-- Tables continue in the inventory `metastore` mode (the room connects participants; each policy below is by par, not by RESTRICTIVE of workspace-local).
-- Assignment instead of SELECT ... INTO (the guard of concepts refuses INTO in migration).

-- Part 1: Columns, fill and keys (such as installation owner: RLS does not block backfill).
ALTER TABLE dados.clean_room_collaborators ALTER COLUMN workspace_id TYPE fundacao.identifier;
UPDATE dados.clean_room_collaborators SET workspace_id = 'default' WHERE workspace_id IS NULL;
ALTER TABLE dados.clean_room_collaborators ALTER COLUMN workspace_id SET NOT NULL;
ALTER TABLE dados.clean_room_collaborators DROP CONSTRAINT clean_room_collaborators_pkey;
ALTER TABLE dados.clean_room_collaborators ADD PRIMARY KEY (room_id, tenant_id, workspace_id);

ALTER TABLE dados.clean_rooms ADD COLUMN owner_workspace_id fundacao.identifier;
UPDATE dados.clean_rooms r SET owner_workspace_id = coalesce((SELECT c.workspace_id FROM dados.clean_room_collaborators c WHERE c.room_id = r.room_id AND c.tenant_id = r.owner_tenant_id ORDER BY c.created_at LIMIT 1), 'default');
ALTER TABLE dados.clean_rooms ALTER COLUMN owner_workspace_id SET NOT NULL;

DROP INDEX dados.clean_room_asset_alias;
CREATE UNIQUE INDEX clean_room_asset_alias ON dados.clean_room_assets (room_id, tenant_id, workspace_id, alias);

ALTER TABLE dados.clean_room_asset_sources ADD COLUMN workspace_id fundacao.identifier;
UPDATE dados.clean_room_asset_sources s SET workspace_id = (SELECT a.workspace_id FROM dados.clean_room_assets a WHERE a.room_id = s.room_id AND a.asset_id = s.asset_id);
ALTER TABLE dados.clean_room_asset_sources ALTER COLUMN workspace_id SET NOT NULL;

-- The event saves the workspace of those who acted; it is null when the author is a workspaceless worker session (run finished, expiration) and the line has no other owner.
ALTER TABLE dados.clean_room_events ADD COLUMN workspace_id fundacao.identifier;
UPDATE dados.clean_room_events e SET workspace_id = (SELECT c.workspace_id FROM dados.clean_room_collaborators c WHERE c.room_id = e.room_id AND c.tenant_id = e.tenant_id ORDER BY c.created_at LIMIT 1);

ALTER TABLE dados.clean_room_directory ADD COLUMN workspace_id fundacao.identifier NOT NULL DEFAULT 'default';
ALTER TABLE dados.clean_room_directory ALTER COLUMN workspace_id DROP DEFAULT;
ALTER TABLE dados.clean_room_directory DROP CONSTRAINT clean_room_directory_tenant_id_key;
-- A workspace may have more than one identifier: the old (hash so of the tenant, already distributed) still goes for the pair and the new (with workspace) as well.
CREATE INDEX clean_room_directory_party ON dados.clean_room_directory (tenant_id, workspace_id);

ALTER TABLE dados.clean_room_notebooks ADD COLUMN author_workspace_id fundacao.identifier;
UPDATE dados.clean_room_notebooks n SET author_workspace_id = coalesce((SELECT c.workspace_id FROM dados.clean_room_collaborators c WHERE c.room_id = n.room_id AND c.tenant_id = n.author_tenant_id ORDER BY c.created_at LIMIT 1), 'default');
ALTER TABLE dados.clean_room_notebooks ALTER COLUMN author_workspace_id SET NOT NULL;

ALTER TABLE dados.clean_room_notebook_versions ADD COLUMN executor_workspace_id fundacao.identifier, ADD COLUMN created_by_workspace_id fundacao.identifier;
UPDATE dados.clean_room_notebook_versions v SET
 executor_workspace_id = coalesce((SELECT c.workspace_id FROM dados.clean_room_collaborators c WHERE c.room_id = v.room_id AND c.tenant_id = v.executor_tenant_id ORDER BY c.created_at LIMIT 1), 'default'),
 created_by_workspace_id = coalesce((SELECT c.workspace_id FROM dados.clean_room_collaborators c WHERE c.room_id = v.room_id AND c.tenant_id = v.created_by_tenant_id ORDER BY c.created_at LIMIT 1), 'default');
ALTER TABLE dados.clean_room_notebook_versions ALTER COLUMN executor_workspace_id SET NOT NULL, ALTER COLUMN created_by_workspace_id SET NOT NULL;

ALTER TABLE dados.clean_room_notebook_reviews ADD COLUMN workspace_id fundacao.identifier;
UPDATE dados.clean_room_notebook_reviews r SET workspace_id = coalesce((SELECT c.workspace_id FROM dados.clean_room_collaborators c WHERE c.room_id = r.room_id AND c.tenant_id = r.tenant_id ORDER BY c.created_at LIMIT 1), 'default');
ALTER TABLE dados.clean_room_notebook_reviews ALTER COLUMN workspace_id SET NOT NULL;
ALTER TABLE dados.clean_room_notebook_reviews DROP CONSTRAINT clean_room_notebook_reviews_pkey;
ALTER TABLE dados.clean_room_notebook_reviews ADD PRIMARY KEY (room_id, notebook_id, version_no, tenant_id, workspace_id, review_no);

ALTER TABLE dados.clean_room_auto_approvals ADD COLUMN workspace_id fundacao.identifier, ADD COLUMN author_workspace_id fundacao.identifier, ADD COLUMN runner_workspace_id fundacao.identifier;
UPDATE dados.clean_room_auto_approvals a SET
 workspace_id = coalesce((SELECT c.workspace_id FROM dados.clean_room_collaborators c WHERE c.room_id = a.room_id AND c.tenant_id = a.tenant_id ORDER BY c.created_at LIMIT 1), 'default'),
 author_workspace_id = CASE WHEN a.author_tenant_id IS NULL THEN NULL ELSE coalesce((SELECT c.workspace_id FROM dados.clean_room_collaborators c WHERE c.room_id = a.room_id AND c.tenant_id = a.author_tenant_id ORDER BY c.created_at LIMIT 1), 'default') END,
 runner_workspace_id = coalesce((SELECT c.workspace_id FROM dados.clean_room_collaborators c WHERE c.room_id = a.room_id AND c.tenant_id = a.runner_tenant_id ORDER BY c.created_at LIMIT 1), 'default');
ALTER TABLE dados.clean_room_auto_approvals ALTER COLUMN workspace_id SET NOT NULL, ALTER COLUMN runner_workspace_id SET NOT NULL;
ALTER TABLE dados.clean_room_auto_approvals ADD CONSTRAINT clean_room_auto_approvals_author_pair CHECK ((author_tenant_id IS NULL) = (author_workspace_id IS NULL));
ALTER TABLE dados.clean_room_auto_approvals DROP CONSTRAINT clean_room_auto_approvals_pkey;
ALTER TABLE dados.clean_room_auto_approvals ADD PRIMARY KEY (room_id, tenant_id, workspace_id);

ALTER TABLE dados.clean_room_runs ADD COLUMN executor_workspace_id fundacao.identifier;
UPDATE dados.clean_room_runs u SET executor_workspace_id = coalesce(
 (SELECT f.workspace_id FROM fundacao.runs f WHERE f.tenant_id = u.executor_tenant_id AND f.run_id::text = u.fundacao_run_id::text LIMIT 1),
 (SELECT c.workspace_id FROM dados.clean_room_collaborators c WHERE c.room_id = u.room_id AND c.tenant_id = u.executor_tenant_id ORDER BY c.created_at LIMIT 1), 'default');
ALTER TABLE dados.clean_room_runs ALTER COLUMN executor_workspace_id SET NOT NULL;

-- The fixed assets are immutable, even for the scheme owner: the trigger comes out only during filling.
ALTER TABLE dados.clean_room_run_assets DISABLE TRIGGER clean_room_run_asset_frozen;
ALTER TABLE dados.clean_room_run_assets ADD COLUMN executor_workspace_id fundacao.identifier;
UPDATE dados.clean_room_run_assets ra SET executor_workspace_id = (SELECT u.executor_workspace_id FROM dados.clean_room_runs u WHERE u.run_id = ra.run_id);
ALTER TABLE dados.clean_room_run_assets ALTER COLUMN executor_workspace_id SET NOT NULL;
ALTER TABLE dados.clean_room_run_assets ENABLE TRIGGER clean_room_run_asset_frozen;
DROP INDEX dados.clean_room_run_asset_alias;
CREATE UNIQUE INDEX clean_room_run_asset_alias ON dados.clean_room_run_assets (run_id, owner_tenant_id, workspace_id, alias);

-- Part 2: functions and policies (like scheme owner).
SET LOCAL ROLE dados_owner;

CREATE FUNCTION dados.cr_me(p_tenant text, p_ws text) RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS
$$ SELECT p_tenant = nullif(current_setting('app.tenant_id', true), '')
  AND (nullif(current_setting('app.workspace_id', true), '') IS NULL OR p_ws = nullif(current_setting('app.workspace_id', true), '')) $$;
GRANT EXECUTE ON FUNCTION dados.cr_me(text, text) TO datacube_app;

-- Support functions per pair.
CREATE OR REPLACE FUNCTION dados.clean_room_active(p_room uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ SELECT EXISTS (SELECT 1 FROM dados.clean_room_collaborators c WHERE c.room_id = p_room AND dados.cr_me(c.tenant_id, c.workspace_id) AND c.state = 'active') $$;
CREATE OR REPLACE FUNCTION dados.clean_room_member(p_room uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ SELECT EXISTS (SELECT 1 FROM dados.clean_room_collaborators c WHERE c.room_id = p_room AND dados.cr_me(c.tenant_id, c.workspace_id)) $$;
CREATE OR REPLACE FUNCTION dados.clean_room_owner(p_room uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ SELECT EXISTS (SELECT 1 FROM dados.clean_rooms r WHERE r.room_id = p_room AND dados.cr_me(r.owner_tenant_id, r.owner_workspace_id)) $$;
CREATE OR REPLACE FUNCTION dados.clean_room_gone(p_room uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ SELECT EXISTS (SELECT 1 FROM dados.clean_rooms r WHERE r.room_id = p_room AND r.deleted_at IS NOT NULL
  AND (dados.cr_me(r.owner_tenant_id, r.owner_workspace_id)
   OR EXISTS (SELECT 1 FROM dados.clean_room_collaborators c WHERE c.room_id = r.room_id AND dados.cr_me(c.tenant_id, c.workspace_id)))) $$;
CREATE OR REPLACE FUNCTION dados.clean_room_sealed(p_room uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ SELECT coalesce((SELECT r.sealed FROM dados.clean_rooms r WHERE r.room_id = p_room
  AND (dados.cr_me(r.owner_tenant_id, r.owner_workspace_id)
   OR EXISTS (SELECT 1 FROM dados.clean_room_collaborators c WHERE c.room_id = r.room_id AND dados.cr_me(c.tenant_id, c.workspace_id)))), true) $$;
CREATE OR REPLACE FUNCTION dados.clean_room_touch(p_room uuid) RETURNS void LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ UPDATE dados.clean_rooms r SET revision = r.revision + 1, updated_at = clock_timestamp() WHERE r.room_id = p_room AND r.deleted_at IS NULL
  AND EXISTS (SELECT 1 FROM dados.clean_room_collaborators c WHERE c.room_id = p_room AND dados.cr_me(c.tenant_id, c.workspace_id) AND c.state = 'active') $$;
-- The identifier names a workspace: the search returns the pair.
DROP FUNCTION dados.clean_room_directory_lookup(text);
CREATE FUNCTION dados.clean_room_directory_lookup(p_identifier text) RETURNS TABLE(tenant_id text, workspace_id text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ SELECT d.tenant_id::text, d.workspace_id::text FROM dados.clean_room_directory d WHERE d.sharing_identifier = p_identifier $$;
REVOKE ALL ON FUNCTION dados.clean_room_directory_lookup(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dados.clean_room_directory_lookup(text) TO datacube_app;

CREATE OR REPLACE FUNCTION dados.clean_room_owner_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ BEGIN
 IF (NEW.owner_tenant_id IS DISTINCT FROM OLD.owner_tenant_id OR NEW.owner_workspace_id IS DISTINCT FROM OLD.owner_workspace_id)
  AND NOT EXISTS (SELECT 1 FROM dados.clean_room_collaborators c WHERE c.room_id = NEW.room_id AND c.tenant_id = NEW.owner_tenant_id AND c.workspace_id = NEW.owner_workspace_id AND c.state = 'active') THEN
  RAISE EXCEPTION 'o novo dono precisa ser colaborador ativo da clean room' USING ERRCODE = '42501';
 END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION dados.clean_room_notebook_version_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM dados.clean_room_collaborators c WHERE c.room_id = NEW.room_id AND c.tenant_id = NEW.executor_tenant_id AND c.workspace_id = NEW.executor_workspace_id AND c.state = 'active') THEN
  RAISE EXCEPTION 'o executor precisa ser colaborador ativo da clean room' USING ERRCODE = '42501';
 END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION dados.clean_room_auto_approval_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM dados.clean_room_collaborators c WHERE c.room_id = NEW.room_id AND c.tenant_id = NEW.runner_tenant_id AND c.workspace_id = NEW.runner_workspace_id AND c.state = 'active')
  OR (NEW.author_tenant_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM dados.clean_room_collaborators c WHERE c.room_id = NEW.room_id AND c.tenant_id = NEW.author_tenant_id AND c.workspace_id = NEW.author_workspace_id AND c.state = 'active'))
  OR (NEW.author_tenant_id = NEW.tenant_id AND NEW.author_workspace_id = NEW.workspace_id) THEN
  RAISE EXCEPTION 'regra de auto-aprovação inválida' USING ERRCODE = '42501';
 END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION dados.clean_room_apply_auto_approvals(p_room uuid, p_notebook uuid, p_version integer) RETURNS integer LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ WITH done AS (
 INSERT INTO dados.clean_room_notebook_reviews(room_id, notebook_id, version_no, tenant_id, workspace_id, review_no, decision, auto)
 SELECT v.room_id, v.notebook_id, v.version_no, a.tenant_id, a.workspace_id, 1, 'approve', true
 FROM dados.clean_room_notebooks n
 JOIN dados.clean_room_notebook_versions v ON v.room_id = n.room_id AND v.notebook_id = n.notebook_id AND v.version_no = n.current_version
 JOIN dados.clean_room_auto_approvals a ON a.room_id = n.room_id
 JOIN dados.clean_room_collaborators c ON c.room_id = a.room_id AND c.tenant_id = a.tenant_id AND c.workspace_id = a.workspace_id AND c.state = 'active'
 WHERE n.room_id = p_room AND n.notebook_id = p_notebook AND v.version_no = p_version
  AND dados.cr_me(n.author_tenant_id, n.author_workspace_id)
  AND NOT (a.tenant_id = n.author_tenant_id AND a.workspace_id = n.author_workspace_id)
  AND a.runner_tenant_id = v.executor_tenant_id AND a.runner_workspace_id = v.executor_workspace_id
  AND (a.author_tenant_id IS NULL OR (a.author_tenant_id = n.author_tenant_id AND a.author_workspace_id = n.author_workspace_id))
  AND v.xmin::text::bigint = (txid_current() % 4294967296)
  AND dados.clean_room_active(p_room)
 RETURNING 1) SELECT count(*)::integer FROM done $$;

-- Actives from the room with the current snapshot of each source, for EXECUTOR (par) of the current version of the notebook.
CREATE OR REPLACE FUNCTION dados.clean_room_run_pinned(p_room uuid, p_notebook uuid)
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
  AND dados.cr_me(v.executor_tenant_id, v.executor_workspace_id)
  AND dados.clean_room_active(p_room)
 ORDER BY a.tenant_id, a.workspace_id, a.alias $$;

CREATE OR REPLACE FUNCTION dados.clean_room_run_pin(p_room uuid, p_notebook uuid, p_run uuid) RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ DECLARE unresolved integer;
BEGIN
 IF NOT EXISTS (
  SELECT 1 FROM dados.clean_room_runs u
  JOIN dados.clean_rooms r ON r.room_id = u.room_id AND r.deleted_at IS NULL
  JOIN dados.clean_room_notebooks n ON n.room_id = u.room_id AND n.notebook_id = u.notebook_id AND n.current_version = u.version_no AND n.name = u.notebook_name
  JOIN dados.clean_room_notebook_versions v ON v.room_id = n.room_id AND v.notebook_id = n.notebook_id AND v.version_no = n.current_version AND v.content_digest = u.content_digest
  WHERE u.run_id = p_run AND u.room_id = p_room AND u.notebook_id = p_notebook AND u.state = 'queued'
   AND dados.cr_me(u.executor_tenant_id, u.executor_workspace_id) AND v.executor_tenant_id = u.executor_tenant_id AND v.executor_workspace_id = u.executor_workspace_id
   AND dados.clean_room_active(p_room)
   AND NOT EXISTS (SELECT 1 FROM dados.clean_room_run_assets x WHERE x.run_id = p_run)
   AND NOT EXISTS (SELECT 1 FROM dados.clean_room_collaborators c WHERE c.room_id = p_room AND c.state = 'active' AND (SELECT rv.decision FROM dados.clean_room_notebook_reviews rv WHERE rv.room_id = p_room AND rv.notebook_id = p_notebook AND rv.version_no = v.version_no AND rv.tenant_id = c.tenant_id AND rv.workspace_id = c.workspace_id ORDER BY rv.review_no DESC LIMIT 1) = 'reject')
   AND NOT EXISTS (SELECT 1 FROM dados.clean_room_collaborators c WHERE c.room_id = p_room AND c.state = 'active' AND NOT (c.tenant_id = n.author_tenant_id AND c.workspace_id = n.author_workspace_id) AND coalesce((SELECT rv.decision FROM dados.clean_room_notebook_reviews rv WHERE rv.room_id = p_room AND rv.notebook_id = p_notebook AND rv.version_no = v.version_no AND rv.tenant_id = c.tenant_id AND rv.workspace_id = c.workspace_id ORDER BY rv.review_no DESC LIMIT 1), '') <> 'approve')
 ) THEN RAISE EXCEPTION 'run não admissível para fixar ativos' USING ERRCODE = '42501'; END IF;
 unresolved := (SELECT count(*) FROM dados.clean_room_run_pinned(p_room, p_notebook) p WHERE p.dataset_id IS NULL OR p.snapshot_id IS NULL);
 IF unresolved > 0 THEN RETURN unresolved; END IF;
 INSERT INTO dados.clean_room_run_assets(run_id, asset_id, room_id, executor_tenant_id, executor_workspace_id, owner_tenant_id, workspace_id, dataset_id, snapshot_id, alias, columns, partition_column, partition_value)
  SELECT p_run, p.asset_id, p_room, u.executor_tenant_id, u.executor_workspace_id, p.owner_tenant_id, p.workspace_id, p.dataset_id, p.snapshot_id, p.alias, p.columns, p.partition_column, p.partition_value
  FROM dados.clean_room_run_pinned(p_room, p_notebook) p JOIN dados.clean_room_runs u ON u.run_id = p_run;
 RETURN 0;
END $$;

-- Cancellation: also returns the executable workspace (the pair decides who cancels the fundacao.runs run).
DROP FUNCTION dados.clean_room_cancel_runs(uuid, text, uuid, text, text);
CREATE FUNCTION dados.clean_room_cancel_runs(p_room uuid, p_scope text, p_id uuid, p_reason text, p_actor text)
RETURNS TABLE(run_id uuid, notebook_name text, version_no integer, fundacao_run_id fundacao.identifier, executor_tenant_id fundacao.identifier, executor_workspace_id fundacao.identifier)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ DECLARE me text := nullif(current_setting('app.tenant_id', true), ''); mews text := nullif(current_setting('app.workspace_id', true), '');
BEGIN
 IF p_reason NOT IN ('canceled_by_request','collaborator_left','asset_removed','notebook_removed','room_deleted') THEN
  RAISE EXCEPTION 'motivo de cancelamento inválido' USING ERRCODE = '22023';
 END IF;
 RETURN QUERY
 WITH done AS (
  UPDATE dados.clean_room_runs r SET state = 'canceled', finished_at = clock_timestamp(), updated_at = clock_timestamp(), cancel_reason = p_reason
  WHERE r.room_id = p_room AND r.state IN ('queued','running') AND CASE p_scope
   WHEN 'run' THEN r.run_id = p_id AND p_reason = 'canceled_by_request' AND dados.clean_room_active(p_room) AND (dados.cr_me(r.executor_tenant_id, r.executor_workspace_id) OR dados.clean_room_owner(p_room))
   WHEN 'tenant' THEN p_reason = 'collaborator_left' AND dados.clean_room_active(p_room) AND NOT dados.clean_room_owner(p_room)
    AND NOT EXISTS (SELECT 1 FROM dados.clean_room_assets a WHERE a.room_id = p_room AND dados.cr_me(a.tenant_id, a.workspace_id))
    AND NOT EXISTS (SELECT 1 FROM dados.clean_room_notebooks n WHERE n.room_id = p_room AND dados.cr_me(n.author_tenant_id, n.author_workspace_id))
    AND (dados.cr_me(r.executor_tenant_id, r.executor_workspace_id) OR EXISTS (SELECT 1 FROM dados.clean_room_run_assets ra WHERE ra.run_id = r.run_id AND dados.cr_me(ra.owner_tenant_id, ra.workspace_id)))
   WHEN 'asset' THEN p_reason = 'asset_removed' AND dados.clean_room_active(p_room) AND NOT EXISTS (SELECT 1 FROM dados.clean_room_assets a WHERE a.room_id = p_room AND a.asset_id = p_id)
    AND EXISTS (SELECT 1 FROM dados.clean_room_run_assets ra WHERE ra.run_id = r.run_id AND ra.asset_id = p_id AND dados.cr_me(ra.owner_tenant_id, ra.workspace_id))
   WHEN 'notebook' THEN p_reason = 'notebook_removed' AND dados.clean_room_active(p_room) AND r.notebook_id = p_id AND NOT EXISTS (SELECT 1 FROM dados.clean_room_notebooks n WHERE n.room_id = p_room AND n.notebook_id = p_id)
   WHEN 'room' THEN p_reason = 'room_deleted' AND dados.clean_room_owner(p_room) AND EXISTS (SELECT 1 FROM dados.clean_rooms c WHERE c.room_id = p_room AND c.deleted_at IS NOT NULL)
   ELSE false END
  RETURNING r.run_id, r.notebook_name, r.version_no, r.fundacao_run_id, r.executor_tenant_id, r.executor_workspace_id
 ), ev AS (
  INSERT INTO dados.clean_room_events(event_id, room_id, tenant_id, workspace_id, kind, actor_subject_id, target)
  SELECT gen_random_uuid(), p_room, me, coalesce(mews, d.executor_workspace_id), 'run_canceled', nullif(p_actor, ''), d.notebook_name || '@v' || d.version_no || ':' || d.run_id FROM done d
 )
 SELECT d.run_id, d.notebook_name, d.version_no, d.fundacao_run_id, d.executor_tenant_id, d.executor_workspace_id FROM done d;
END $$;
REVOKE ALL ON FUNCTION dados.clean_room_cancel_runs(uuid, text, uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dados.clean_room_cancel_runs(uuid, text, uuid, text, text) TO datacube_app;

CREATE OR REPLACE FUNCTION dados.clean_room_run_valid(p_run uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ SELECT EXISTS (
  SELECT 1 FROM dados.clean_room_runs u
  JOIN dados.clean_rooms r ON r.room_id = u.room_id AND r.deleted_at IS NULL
  JOIN dados.clean_room_notebooks n ON n.room_id = u.room_id AND n.notebook_id = u.notebook_id AND n.current_version = u.version_no AND n.name = u.notebook_name
  JOIN dados.clean_room_notebook_versions v ON v.room_id = n.room_id AND v.notebook_id = n.notebook_id AND v.version_no = n.current_version AND v.content_digest = u.content_digest
  WHERE u.run_id = p_run AND u.state IN ('queued','running') AND dados.cr_me(u.executor_tenant_id, u.executor_workspace_id) AND v.executor_tenant_id = u.executor_tenant_id AND v.executor_workspace_id = u.executor_workspace_id
   AND EXISTS (SELECT 1 FROM dados.clean_room_collaborators c WHERE c.room_id = u.room_id AND c.tenant_id = u.executor_tenant_id AND c.workspace_id = u.executor_workspace_id AND c.state = 'active')
   AND NOT EXISTS (SELECT 1 FROM dados.clean_room_collaborators c WHERE c.room_id = u.room_id AND c.state = 'active' AND (SELECT rv.decision FROM dados.clean_room_notebook_reviews rv WHERE rv.room_id = u.room_id AND rv.notebook_id = u.notebook_id AND rv.version_no = v.version_no AND rv.tenant_id = c.tenant_id AND rv.workspace_id = c.workspace_id ORDER BY rv.review_no DESC LIMIT 1) = 'reject')
   AND NOT EXISTS (SELECT 1 FROM dados.clean_room_collaborators c WHERE c.room_id = u.room_id AND c.state = 'active' AND NOT (c.tenant_id = n.author_tenant_id AND c.workspace_id = n.author_workspace_id) AND coalesce((SELECT rv.decision FROM dados.clean_room_notebook_reviews rv WHERE rv.room_id = u.room_id AND rv.notebook_id = u.notebook_id AND rv.version_no = v.version_no AND rv.tenant_id = c.tenant_id AND rv.workspace_id = c.workspace_id ORDER BY rv.review_no DESC LIMIT 1), '') <> 'approve')
   AND NOT EXISTS (SELECT 1 FROM dados.clean_room_run_assets ra WHERE ra.run_id = u.run_id AND NOT EXISTS (
    SELECT 1 FROM dados.clean_room_assets a JOIN dados.clean_room_collaborators c ON c.room_id = a.room_id AND c.tenant_id = a.tenant_id AND c.workspace_id = a.workspace_id AND c.state = 'active'
    WHERE a.room_id = ra.room_id AND a.asset_id = ra.asset_id AND a.tenant_id = ra.owner_tenant_id AND a.workspace_id = ra.workspace_id))
 ) $$;

-- fundacao.runs run tracking: the executor pair is (tenant, workspace) of the run itself.
CREATE OR REPLACE FUNCTION dados.clean_room_run_follow() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS
$$ DECLARE target text; note text; dig text;
BEGIN
 IF NEW.state = OLD.state THEN RETURN NEW; END IF;
 target := CASE NEW.state WHEN 'accepted' THEN 'queued' WHEN 'queued' THEN 'queued' WHEN 'succeeded' THEN 'succeeded' WHEN 'canceled' THEN 'canceled' WHEN 'failed' THEN 'failed' WHEN 'expired' THEN 'failed' ELSE 'running' END;
 IF target = 'queued' THEN RETURN NEW; END IF;
 IF target IN ('running','succeeded','failed') THEN
  UPDATE dados.clean_room_runs SET state = 'running', updated_at = clock_timestamp() WHERE executor_tenant_id = NEW.tenant_id AND executor_workspace_id = NEW.workspace_id AND fundacao_run_id = NEW.run_id AND state = 'queued';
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
  WHERE executor_tenant_id = NEW.tenant_id AND executor_workspace_id = NEW.workspace_id AND fundacao_run_id = NEW.run_id AND state IN ('queued','running')
  RETURNING room_id, run_id, notebook_name, version_no, executor_tenant_id, executor_workspace_id, state
 )
 INSERT INTO dados.clean_room_events(event_id, room_id, tenant_id, workspace_id, kind, actor_subject_id, target)
 SELECT gen_random_uuid(), u.room_id, u.executor_tenant_id, u.executor_workspace_id, CASE u.state WHEN 'canceled' THEN 'run_canceled' ELSE 'run_finished' END, NULL,
  u.notebook_name || '@v' || u.version_no || ':' || u.run_id || CASE WHEN u.state = 'succeeded' THEN coalesce((SELECT ' out=' || string_agg(o.table_name || ':' || o.row_count || ':' || substr(o.output_digest, 8, 16), ',' ORDER BY o.table_name) FROM dados.clean_room_run_outputs o WHERE o.run_id = u.run_id), '') ELSE '' END
 FROM u;
 RETURN NEW;
END $$;

-- Run result: the executable pair is (tenant, workspace) of the result line.
CREATE OR REPLACE FUNCTION dados.clean_room_result_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ DECLARE rid uuid;
BEGIN
 rid := (SELECT u.run_id FROM dados.clean_room_runs u WHERE u.executor_tenant_id = NEW.tenant_id AND u.executor_workspace_id = NEW.workspace_id AND u.fundacao_run_id::text = NEW.result_id::text FOR SHARE);
 IF rid IS NOT NULL AND NOT dados.clean_room_run_valid(rid) THEN
  RAISE EXCEPTION 'resultado de clean room recusado: o run não está mais válido' USING ERRCODE = '42501';
 END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION dados.clean_room_discard_result(p_run uuid) RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ DECLARE r dados.clean_room_runs; t text; w text; f text; n integer;
BEGIN
 r := (SELECT u FROM dados.clean_room_runs u
  WHERE u.run_id = p_run AND u.state = 'canceled' AND u.fundacao_run_id IS NOT NULL AND nullif(current_setting('app.tenant_id', true), '') IS NOT NULL
   AND EXISTS (SELECT 1 FROM dados.clean_room_collaborators c WHERE c.room_id = u.room_id AND dados.cr_me(c.tenant_id, c.workspace_id)));
 IF r.run_id IS NULL THEN RETURN 0; END IF;
 t := r.executor_tenant_id; w := r.executor_workspace_id; f := r.fundacao_run_id;
 DELETE FROM dados.results WHERE tenant_id = t AND workspace_id = w AND result_id::text = f;
 GET DIAGNOSTICS n = ROW_COUNT;
 RETURN n;
END $$;
CREATE OR REPLACE FUNCTION dados.clean_room_result_owned(p_result text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ SELECT EXISTS (SELECT 1 FROM dados.clean_room_runs u WHERE dados.cr_me(u.executor_tenant_id, u.executor_workspace_id) AND u.fundacao_run_id::text = p_result) $$;

-- Outputs. Workspace informed by the dispatcher must be the run executable.
CREATE OR REPLACE FUNCTION dados.clean_room_output_record(p_fundacao_run text, p_workspace text, p_table text, p_catalog text, p_schema text, p_dataset text, p_rows bigint, p_bytes bigint, p_digest text, p_columns jsonb, p_preview jsonb, p_truncated boolean) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ DECLARE me text := nullif(current_setting('app.tenant_id', true), ''); rid uuid; n integer;
BEGIN
 IF nullif(p_workspace, '') IS NULL THEN
  RAISE EXCEPTION 'saída recusada: workspace do executor ausente' USING ERRCODE = '22023';
 END IF;
 rid := (SELECT u.run_id FROM dados.clean_room_runs u WHERE u.executor_tenant_id = me AND u.executor_workspace_id = p_workspace AND dados.cr_me(u.executor_tenant_id, u.executor_workspace_id) AND u.fundacao_run_id::text = p_fundacao_run AND u.state IN ('queued','running') FOR SHARE);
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

CREATE OR REPLACE FUNCTION dados.clean_room_owner_outputs(p_room uuid, p_run uuid) RETURNS TABLE(table_name text, catalog_name text, schema_name text, row_count bigint, byte_count bigint, output_digest text, created_at timestamptz, expires_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ SELECT o.table_name, o.catalog_name, o.schema_name, o.row_count, o.byte_count, o.output_digest, o.created_at, u.expires_at
   FROM dados.clean_room_run_outputs o
   JOIN dados.clean_room_runs u ON u.run_id = o.run_id
   JOIN dados.clean_rooms r ON r.room_id = u.room_id
   WHERE r.room_id = p_room AND u.run_id = p_run AND r.state = 'active' AND dados.cr_me(r.owner_tenant_id, r.owner_workspace_id)
     AND u.state = 'succeeded' AND u.expires_at > clock_timestamp() AND o.purge_requested_at IS NULL AND o.purged_at IS NULL
   ORDER BY o.table_name $$;
CREATE OR REPLACE FUNCTION dados.clean_room_owner_output_rows(p_room uuid, p_run uuid, p_table text, p_offset integer, p_limit integer) RETURNS TABLE(col_defs jsonb, row_data jsonb, total integer, digest text, truncated boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ SELECT o.column_defs,
     coalesce((SELECT jsonb_agg(e.v ORDER BY e.i) FROM jsonb_array_elements(o.preview) WITH ORDINALITY AS e(v, i) WHERE e.i > greatest(p_offset, 0) AND e.i <= greatest(p_offset, 0) + least(greatest(p_limit, 1), 1000)), '[]'::jsonb),
     jsonb_array_length(o.preview), o.output_digest, o.preview_truncated
   FROM dados.clean_room_run_outputs o
   JOIN dados.clean_room_runs u ON u.run_id = o.run_id
   JOIN dados.clean_rooms r ON r.room_id = u.room_id
   WHERE r.room_id = p_room AND u.run_id = p_run AND o.table_name = p_table AND r.state = 'active' AND dados.cr_me(r.owner_tenant_id, r.owner_workspace_id)
     AND u.state = 'succeeded' AND u.expires_at > clock_timestamp() AND o.purge_requested_at IS NULL AND o.purged_at IS NULL $$;
CREATE OR REPLACE FUNCTION dados.clean_room_executor_output_rows(p_room uuid, p_run uuid, p_table text, p_subject text, p_offset integer, p_limit integer) RETURNS TABLE(col_defs jsonb, row_data jsonb, total integer, digest text, truncated boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ SELECT o.column_defs,
     coalesce((SELECT jsonb_agg(e.v ORDER BY e.i) FROM jsonb_array_elements(o.preview) WITH ORDINALITY AS e(v, i) WHERE e.i > greatest(p_offset, 0) AND e.i <= greatest(p_offset, 0) + least(greatest(p_limit, 1), 1000)), '[]'::jsonb),
     jsonb_array_length(o.preview), o.output_digest, o.preview_truncated
   FROM dados.clean_room_run_outputs o
   JOIN dados.clean_room_runs u ON u.run_id = o.run_id
   JOIN dados.clean_rooms r ON r.room_id = u.room_id
   WHERE r.room_id = p_room AND u.run_id = p_run AND o.table_name = p_table AND r.state = 'active'
     AND dados.cr_me(u.executor_tenant_id, u.executor_workspace_id) AND o.executor_tenant_id = u.executor_tenant_id AND o.workspace_id = u.executor_workspace_id AND u.executor_subject_id = p_subject
     AND u.state = 'succeeded' AND u.expires_at > clock_timestamp() AND o.purge_requested_at IS NULL AND o.purged_at IS NULL $$;

DROP FUNCTION dados.clean_room_outputs_mark_purge(uuid, uuid);
CREATE FUNCTION dados.clean_room_outputs_mark_purge(p_room uuid, p_run uuid) RETURNS TABLE(run_id uuid, executor_tenant_id fundacao.identifier, executor_workspace_id fundacao.identifier)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ BEGIN
 RETURN QUERY
 WITH marked AS (
  UPDATE dados.clean_room_run_outputs o SET purge_requested_at = coalesce(o.purge_requested_at, clock_timestamp())
  FROM dados.clean_room_runs u JOIN dados.clean_rooms r ON r.room_id = u.room_id
  WHERE o.run_id = u.run_id AND u.room_id = p_room AND (p_run IS NULL OR u.run_id = p_run) AND nullif(current_setting('app.tenant_id', true), '') IS NOT NULL
   AND (u.state = 'canceled' OR r.deleted_at IS NOT NULL)
   AND EXISTS (SELECT 1 FROM dados.clean_room_collaborators c WHERE c.room_id = u.room_id AND dados.cr_me(c.tenant_id, c.workspace_id))
  RETURNING o.run_id AS rid, o.executor_tenant_id AS tid, o.workspace_id AS wid
 )
 SELECT DISTINCT m.rid, m.tid, m.wid FROM marked m;
END $$;
REVOKE ALL ON FUNCTION dados.clean_room_outputs_mark_purge(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dados.clean_room_outputs_mark_purge(uuid, uuid) TO datacube_app;

CREATE OR REPLACE FUNCTION dados.clean_room_output_purged(p_run uuid, p_table text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ UPDATE dados.clean_room_run_outputs SET purged_at = coalesce(purged_at, clock_timestamp()), preview = '[]'::jsonb
   WHERE run_id = p_run AND table_name = p_table AND dados.cr_me(executor_tenant_id, workspace_id) $$;
CREATE OR REPLACE FUNCTION dados.clean_room_files_pending() RETURNS TABLE(run_id uuid, table_name text, dataset_id fundacao.identifier, workspace_id fundacao.identifier)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ SELECT o.run_id, o.table_name, o.dataset_id, o.workspace_id FROM dados.clean_room_run_outputs o
   WHERE dados.cr_me(o.executor_tenant_id, o.workspace_id) AND o.purged_at IS NOT NULL AND o.files_cleaned_at IS NULL ORDER BY o.run_id, o.table_name $$;
CREATE OR REPLACE FUNCTION dados.clean_room_files_cleaned(p_run uuid, p_table text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ UPDATE dados.clean_room_run_outputs SET files_cleaned_at = coalesce(files_cleaned_at, clock_timestamp())
   WHERE run_id = p_run AND table_name = p_table AND purged_at IS NOT NULL AND dados.cr_me(executor_tenant_id, workspace_id) $$;
CREATE OR REPLACE FUNCTION dados.clean_room_mark_expired(p_now timestamptz) RETURNS TABLE(run_id uuid)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ WITH due AS (
  SELECT u.run_id FROM dados.clean_room_runs u WHERE dados.cr_me(u.executor_tenant_id, u.executor_workspace_id) AND u.state = 'succeeded' AND u.expires_at <= least(p_now, clock_timestamp())
 ), marked AS (
  UPDATE dados.clean_room_run_outputs o SET purge_requested_at = coalesce(o.purge_requested_at, clock_timestamp()) FROM due d WHERE o.run_id = d.run_id RETURNING o.run_id
 )
 SELECT d.run_id FROM due d $$;
CREATE OR REPLACE FUNCTION dados.clean_room_purge_pending() RETURNS TABLE(run_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ SELECT DISTINCT o.run_id FROM dados.clean_room_run_outputs o
   WHERE dados.cr_me(o.executor_tenant_id, o.workspace_id) AND o.purge_requested_at IS NOT NULL AND o.purged_at IS NULL $$;
CREATE OR REPLACE FUNCTION dados.clean_room_expire_run(p_run uuid, p_now timestamptz) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ DECLARE r dados.clean_room_runs;
BEGIN
 r := (SELECT u FROM dados.clean_room_runs u WHERE u.run_id = p_run AND dados.cr_me(u.executor_tenant_id, u.executor_workspace_id) AND u.state = 'succeeded' AND u.expires_at <= least(p_now, clock_timestamp()) FOR UPDATE);
 IF r.run_id IS NULL THEN RETURN false; END IF;
 IF EXISTS (SELECT 1 FROM dados.clean_room_run_outputs o WHERE o.run_id = p_run AND (o.purged_at IS NULL OR o.files_cleaned_at IS NULL)) THEN RETURN false; END IF;
 UPDATE dados.clean_room_runs SET state = 'expired', updated_at = clock_timestamp(), message = 'Saída apagada após 30 dias.' WHERE run_id = p_run;
 INSERT INTO dados.clean_room_events(event_id, room_id, tenant_id, workspace_id, kind, actor_subject_id, target)
 VALUES (gen_random_uuid(), r.room_id, r.executor_tenant_id, r.executor_workspace_id, 'run_output_expired', NULL, r.notebook_name || '@v' || r.version_no || ':' || r.run_id);
 RETURN true;
END $$;

-- Policies by par.
DROP POLICY room_create ON dados.clean_rooms;
DROP POLICY room_change ON dados.clean_rooms;
DROP POLICY room_read ON dados.clean_rooms;
CREATE POLICY room_read ON dados.clean_rooms FOR SELECT TO datacube_app USING (dados.cr_me(owner_tenant_id, owner_workspace_id) OR dados.clean_room_member(room_id));
CREATE POLICY room_create ON dados.clean_rooms FOR INSERT TO datacube_app
 WITH CHECK (dados.cr_me(owner_tenant_id, owner_workspace_id) AND created_by_tenant_id = nullif(current_setting('app.tenant_id', true), '') AND NOT sealed);
CREATE POLICY room_change ON dados.clean_rooms FOR UPDATE TO datacube_app USING (dados.cr_me(owner_tenant_id, owner_workspace_id)) WITH CHECK (true);
GRANT UPDATE (owner_workspace_id) ON dados.clean_rooms TO datacube_app;

DROP POLICY collaborator_read ON dados.clean_room_collaborators;
DROP POLICY collaborator_change ON dados.clean_room_collaborators;
DROP POLICY collaborator_create ON dados.clean_room_collaborators;
DROP POLICY collaborator_leave ON dados.clean_room_collaborators;
CREATE POLICY collaborator_read ON dados.clean_room_collaborators FOR SELECT TO datacube_app USING (dados.cr_me(tenant_id, workspace_id) OR dados.clean_room_active(room_id));
CREATE POLICY collaborator_create ON dados.clean_room_collaborators FOR INSERT TO datacube_app
 WITH CHECK (dados.clean_room_owner(room_id) AND NOT dados.clean_room_sealed(room_id)
  AND ((role = 'creator' AND state = 'active' AND dados.cr_me(tenant_id, workspace_id)) OR (role = 'collaborator' AND state = 'invited')));
-- The guest accepts the invitation itself (by the invited workspace) and nothing else; the line's workspace never changes.
CREATE POLICY collaborator_change ON dados.clean_room_collaborators FOR UPDATE TO datacube_app
 USING (dados.cr_me(tenant_id, workspace_id) AND state = 'invited')
 WITH CHECK (dados.cr_me(tenant_id, workspace_id) AND state = 'active');
CREATE POLICY collaborator_leave ON dados.clean_room_collaborators FOR DELETE TO datacube_app
 USING ((dados.cr_me(tenant_id, workspace_id) AND NOT dados.clean_room_owner(room_id)) OR (dados.clean_room_owner(room_id) AND dados.clean_room_gone(room_id)));
REVOKE UPDATE (workspace_id) ON dados.clean_room_collaborators FROM datacube_app;

DROP POLICY asset_create ON dados.clean_room_assets;
DROP POLICY asset_change ON dados.clean_room_assets;
DROP POLICY asset_remove ON dados.clean_room_assets;
CREATE POLICY asset_create ON dados.clean_room_assets FOR INSERT TO datacube_app WITH CHECK (dados.cr_me(tenant_id, workspace_id) AND dados.clean_room_active(room_id));
CREATE POLICY asset_change ON dados.clean_room_assets FOR UPDATE TO datacube_app
 USING (dados.cr_me(tenant_id, workspace_id) AND dados.clean_room_active(room_id))
 WITH CHECK (dados.cr_me(tenant_id, workspace_id) AND dados.clean_room_active(room_id));
CREATE POLICY asset_remove ON dados.clean_room_assets FOR DELETE TO datacube_app
 USING ((dados.cr_me(tenant_id, workspace_id) AND dados.clean_room_active(room_id)) OR (dados.clean_room_owner(room_id) AND dados.clean_room_gone(room_id)));

DROP POLICY tenant_isolation ON dados.clean_room_asset_sources;
CREATE POLICY tenant_isolation ON dados.clean_room_asset_sources TO datacube_app
 USING (dados.cr_me(tenant_id, workspace_id)) WITH CHECK (dados.cr_me(tenant_id, workspace_id));

DROP POLICY event_create ON dados.clean_room_events;
CREATE POLICY event_create ON dados.clean_room_events FOR INSERT TO datacube_app
 WITH CHECK (dados.cr_me(tenant_id, workspace_id) AND dados.clean_room_member(room_id));

DROP POLICY directory_read ON dados.clean_room_directory;
DROP POLICY directory_create ON dados.clean_room_directory;
CREATE POLICY directory_read ON dados.clean_room_directory FOR SELECT TO datacube_app USING (dados.cr_me(tenant_id, workspace_id));
CREATE POLICY directory_create ON dados.clean_room_directory FOR INSERT TO datacube_app WITH CHECK (dados.cr_me(tenant_id, workspace_id));

DROP POLICY notebook_create ON dados.clean_room_notebooks;
DROP POLICY notebook_change ON dados.clean_room_notebooks;
DROP POLICY notebook_remove ON dados.clean_room_notebooks;
CREATE POLICY notebook_create ON dados.clean_room_notebooks FOR INSERT TO datacube_app WITH CHECK (dados.cr_me(author_tenant_id, author_workspace_id) AND dados.clean_room_active(room_id));
CREATE POLICY notebook_change ON dados.clean_room_notebooks FOR UPDATE TO datacube_app
 USING (dados.cr_me(author_tenant_id, author_workspace_id) AND dados.clean_room_active(room_id))
 WITH CHECK (dados.cr_me(author_tenant_id, author_workspace_id) AND dados.clean_room_active(room_id));
CREATE POLICY notebook_remove ON dados.clean_room_notebooks FOR DELETE TO datacube_app
 USING ((dados.cr_me(author_tenant_id, author_workspace_id) AND dados.clean_room_active(room_id)) OR dados.clean_room_owner(room_id));

DROP POLICY version_create ON dados.clean_room_notebook_versions;
CREATE POLICY version_create ON dados.clean_room_notebook_versions FOR INSERT TO datacube_app
 WITH CHECK (dados.cr_me(created_by_tenant_id, created_by_workspace_id) AND dados.clean_room_active(room_id)
  AND EXISTS (SELECT 1 FROM dados.clean_room_notebooks n WHERE n.room_id = clean_room_notebook_versions.room_id AND n.notebook_id = clean_room_notebook_versions.notebook_id
   AND dados.cr_me(n.author_tenant_id, n.author_workspace_id)));

DROP POLICY review_create ON dados.clean_room_notebook_reviews;
DROP POLICY review_remove ON dados.clean_room_notebook_reviews;
CREATE POLICY review_create ON dados.clean_room_notebook_reviews FOR INSERT TO datacube_app
 WITH CHECK (dados.cr_me(tenant_id, workspace_id) AND NOT auto AND dados.clean_room_active(room_id)
  AND EXISTS (SELECT 1 FROM dados.clean_room_notebooks n WHERE n.room_id = clean_room_notebook_reviews.room_id AND n.notebook_id = clean_room_notebook_reviews.notebook_id
   AND n.current_version = clean_room_notebook_reviews.version_no));
CREATE POLICY review_remove ON dados.clean_room_notebook_reviews FOR DELETE TO datacube_app USING (dados.cr_me(tenant_id, workspace_id));

DROP POLICY rule_own ON dados.clean_room_auto_approvals;
CREATE POLICY rule_own ON dados.clean_room_auto_approvals TO datacube_app
 USING (dados.cr_me(tenant_id, workspace_id) AND dados.clean_room_active(room_id))
 WITH CHECK (dados.cr_me(tenant_id, workspace_id) AND dados.clean_room_active(room_id));
GRANT UPDATE (author_workspace_id, runner_workspace_id) ON dados.clean_room_auto_approvals TO datacube_app;

DROP POLICY run_create ON dados.clean_room_runs;
DROP POLICY run_change ON dados.clean_room_runs;
CREATE POLICY run_create ON dados.clean_room_runs FOR INSERT TO datacube_app
 WITH CHECK (dados.cr_me(executor_tenant_id, executor_workspace_id) AND dados.clean_room_active(room_id) AND state = 'queued');
CREATE POLICY run_change ON dados.clean_room_runs FOR UPDATE TO datacube_app
 USING (dados.cr_me(executor_tenant_id, executor_workspace_id)) WITH CHECK (dados.cr_me(executor_tenant_id, executor_workspace_id));

DROP POLICY run_asset_read ON dados.clean_room_run_assets;
CREATE POLICY run_asset_read ON dados.clean_room_run_assets FOR SELECT TO datacube_app USING (dados.cr_me(executor_tenant_id, executor_workspace_id));

DROP POLICY output_read ON dados.clean_room_run_outputs;
CREATE POLICY output_read ON dados.clean_room_run_outputs FOR SELECT TO datacube_app USING (dados.cr_me(executor_tenant_id, workspace_id));
RESET ROLE;
