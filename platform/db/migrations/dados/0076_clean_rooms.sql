-- CAT-08 (slice 1): Clean Rooms. Register, employees, assets (only registration and snapshot of metadata) and audit.
-- A clean room connects tenants of the same facility. RLS continues by tenant, with a deliberate and narrow exception:
-- only the tenant who is a collaborator ATIVO (accepted the invitation) sees other employees, the metadata of the assets and the events.
-- The pending guest sees only the line of the room (name and who invited) and the invitation itself, to decide whether to accept or refuse.
-- As in Databricks, employees are fixed after creation: the collaborator line is born only while the room is not sealed (sealed).
-- Only the tenant owner changes the room (definite name, overwriter, exclusion); the others only move their own assets and can leave.
-- Data lines never live here. The origin of the asset (table and partition) is in a separate table, only from the tenant owner.
-- SECURITY DEFINER functions read tables as dados_owner by TO dados_owner policies; the policies of the app are TO datacube_app, without recursion.
SET LOCAL ROLE dados_owner;
CREATE TABLE dados.clean_rooms (
 room_id uuid NOT NULL PRIMARY KEY,
 name text NOT NULL CHECK (name ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$'),
 owner_tenant_id fundacao.identifier NOT NULL,
 owner_subject_id fundacao.identifier,
 owner_kind text CHECK (owner_kind IN ('human','service')),
 created_by_tenant_id fundacao.identifier NOT NULL,
 created_by fundacao.identifier NOT NULL,
 state text NOT NULL DEFAULT 'active' CHECK (state IN ('active','deleted')),
 network_policy text NOT NULL DEFAULT 'restricted' CHECK (network_policy = 'restricted'),
 owner_alias text NOT NULL CHECK (owner_alias ~ '^[a-z][a-z0-9_]{0,62}$'),
 creator_alias text NOT NULL CHECK (creator_alias ~ '^[a-z][a-z0-9_]{0,62}$'),
 sealed boolean NOT NULL DEFAULT false,
 revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 deleted_at timestamptz,
 CHECK ((owner_subject_id IS NULL) = (owner_kind IS NULL))
);
CREATE UNIQUE INDEX clean_room_name ON dados.clean_rooms (lower(name)) WHERE deleted_at IS NULL;
CREATE TABLE dados.clean_room_collaborators (
 room_id uuid NOT NULL REFERENCES dados.clean_rooms(room_id),
 tenant_id fundacao.identifier NOT NULL,
 workspace_id fundacao.identifier,
 alias text NOT NULL CHECK (alias ~ '^[a-z][a-z0-9_]{0,62}$' AND alias <> 'central'),
 role text NOT NULL CHECK (role IN ('creator','collaborator')),
 state text NOT NULL CHECK (state IN ('invited','active')),
 sharing_identifier text NOT NULL CHECK (sharing_identifier ~ '^local:[a-f0-9]{64}$'),
 invited_by fundacao.identifier NOT NULL,
 accepted_by fundacao.identifier,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 accepted_at timestamptz,
 PRIMARY KEY (room_id, tenant_id),
 CHECK ((state = 'active') = (accepted_at IS NOT NULL))
);
CREATE UNIQUE INDEX clean_room_collaborator_alias ON dados.clean_room_collaborators (room_id, alias);
-- Metadata that other employees see: name (alias), type and columns. No lines.
CREATE TABLE dados.clean_room_assets (
 room_id uuid NOT NULL REFERENCES dados.clean_rooms(room_id),
 asset_id uuid NOT NULL,
 tenant_id fundacao.identifier NOT NULL,
 workspace_id fundacao.identifier NOT NULL,
 kind text NOT NULL CHECK (kind IN ('table','view')),
 alias text NOT NULL CHECK (alias ~ '^[a-z][a-z0-9_]{0,62}$'),
 partitioned boolean NOT NULL DEFAULT false,
 columns jsonb NOT NULL CHECK (jsonb_typeof(columns) = 'array' AND jsonb_array_length(columns) BETWEEN 1 AND 1000),
 revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
 created_by fundacao.identifier NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY (room_id, asset_id)
);
CREATE UNIQUE INDEX clean_room_asset_alias ON dados.clean_room_assets (room_id, tenant_id, alias);
-- Asset origin: Only the tenant owner reads. Others never see catalog, schema, table or partition.
CREATE TABLE dados.clean_room_asset_sources (
 room_id uuid NOT NULL,
 asset_id uuid NOT NULL,
 tenant_id fundacao.identifier NOT NULL,
 catalog_name text NOT NULL,
 schema_name text NOT NULL,
 table_name text NOT NULL,
 partition_column text,
 partition_value text,
 PRIMARY KEY (room_id, asset_id),
 FOREIGN KEY (room_id, asset_id) REFERENCES dados.clean_room_assets(room_id, asset_id) ON DELETE CASCADE,
 CHECK ((partition_column IS NULL) = (partition_value IS NULL))
);
CREATE TABLE dados.clean_room_events (
 event_id uuid NOT NULL PRIMARY KEY,
 room_id uuid NOT NULL REFERENCES dados.clean_rooms(room_id),
 tenant_id fundacao.identifier NOT NULL,
 kind text NOT NULL CHECK (kind IN ('room_created','collaborator_invited','collaborator_accepted','asset_added','asset_revised','asset_removed','collaborator_declined','collaborator_left','owner_changed','room_deleted','room_expired')),
 actor_subject_id fundacao.identifier,
 target text,
 occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX clean_room_events_room ON dados.clean_room_events (room_id, occurred_at, event_id);
-- room_expired exists in the contract, but there is still no trigger that emits it (the room does not expire on this slice).
-- Sharing identifier directory (public, never credential): allows you to invite a tenant without reading data from him.
CREATE TABLE dados.clean_room_directory (
 sharing_identifier text NOT NULL PRIMARY KEY CHECK (sharing_identifier ~ '^local:[a-f0-9]{64}$'),
 tenant_id fundacao.identifier NOT NULL UNIQUE,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- Support functions: read as dados_owner, with search_path fixed, and only respond on the session tenant (or on a given public).
CREATE FUNCTION dados.clean_room_active(p_room uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ SELECT EXISTS (SELECT 1 FROM dados.clean_room_collaborators c WHERE c.room_id = p_room AND c.tenant_id = nullif(current_setting('app.tenant_id', true), '') AND c.state = 'active') $$;
CREATE FUNCTION dados.clean_room_member(p_room uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ SELECT EXISTS (SELECT 1 FROM dados.clean_room_collaborators c WHERE c.room_id = p_room AND c.tenant_id = nullif(current_setting('app.tenant_id', true), '')) $$;
-- No function receives tenant: all use the session tenant, so whoever left or never entered does not discover owner, state or collaborators.
CREATE FUNCTION dados.clean_room_owner(p_room uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ SELECT EXISTS (SELECT 1 FROM dados.clean_rooms r WHERE r.room_id = p_room AND r.owner_tenant_id = nullif(current_setting('app.tenant_id', true), '')) $$;
-- "Is the room gone, for me that I am an owner or a member?" For those who are not, always false.
CREATE FUNCTION dados.clean_room_gone(p_room uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ SELECT EXISTS (SELECT 1 FROM dados.clean_rooms r WHERE r.room_id = p_room AND r.deleted_at IS NOT NULL
  AND (r.owner_tenant_id = nullif(current_setting('app.tenant_id', true), '')
   OR EXISTS (SELECT 1 FROM dados.clean_room_collaborators c WHERE c.room_id = r.room_id AND c.tenant_id = nullif(current_setting('app.tenant_id', true), '')))) $$;
-- Only responds to owner or member; for the others returns true (closed), equal to a room that does not exist.
CREATE FUNCTION dados.clean_room_sealed(p_room uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ SELECT coalesce((SELECT r.sealed FROM dados.clean_rooms r WHERE r.room_id = p_room
  AND (r.owner_tenant_id = nullif(current_setting('app.tenant_id', true), '')
   OR EXISTS (SELECT 1 FROM dados.clean_room_collaborators c WHERE c.room_id = r.room_id AND c.tenant_id = nullif(current_setting('app.tenant_id', true), '')))), true) $$;
-- Accepting and leaving changes the list of employees: up the revision of the room (old If-Match failure). Only owner or member; the UPDATE policy of the app is only from owner.
CREATE FUNCTION dados.clean_room_touch(p_room uuid) RETURNS void LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ UPDATE dados.clean_rooms r SET revision = r.revision + 1, updated_at = clock_timestamp() WHERE r.room_id = p_room AND r.deleted_at IS NULL
  AND EXISTS (SELECT 1 FROM dados.clean_room_collaborators c WHERE c.room_id = p_room AND c.tenant_id = nullif(current_setting('app.tenant_id', true), '')) $$;
-- Search by exact identifier: the entire directory is never listable.
CREATE FUNCTION dados.clean_room_directory_lookup(p_identifier text) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ SELECT d.tenant_id::text FROM dados.clean_room_directory d WHERE d.sharing_identifier = p_identifier $$;
CREATE FUNCTION dados.clean_room_seal_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS
$$ BEGIN IF OLD.sealed AND NOT NEW.sealed THEN RAISE EXCEPTION 'clean room selada não reabre' USING ERRCODE = '42501'; END IF; RETURN NEW; END $$;
CREATE TRIGGER clean_room_seal BEFORE UPDATE ON dados.clean_rooms FOR EACH ROW EXECUTE FUNCTION dados.clean_room_seal_guard();
-- The owner exchange is validated here, inside: the new owner needs to be active collaborator of the room.
CREATE FUNCTION dados.clean_room_owner_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ BEGIN
 IF NEW.owner_tenant_id IS DISTINCT FROM OLD.owner_tenant_id AND NOT EXISTS (SELECT 1 FROM dados.clean_room_collaborators c WHERE c.room_id = NEW.room_id AND c.tenant_id = NEW.owner_tenant_id AND c.state = 'active') THEN
  RAISE EXCEPTION 'o novo dono precisa ser colaborador ativo da clean room' USING ERRCODE = '42501';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER clean_room_owner_check BEFORE UPDATE ON dados.clean_rooms FOR EACH ROW EXECUTE FUNCTION dados.clean_room_owner_guard();
REVOKE ALL ON FUNCTION dados.clean_room_active(uuid), dados.clean_room_member(uuid), dados.clean_room_owner(uuid), dados.clean_room_gone(uuid), dados.clean_room_sealed(uuid), dados.clean_room_directory_lookup(text), dados.clean_room_touch(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dados.clean_room_active(uuid), dados.clean_room_member(uuid), dados.clean_room_owner(uuid), dados.clean_room_gone(uuid), dados.clean_room_sealed(uuid), dados.clean_room_directory_lookup(text), dados.clean_room_touch(uuid) TO datacube_app;

ALTER TABLE dados.clean_rooms ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.clean_rooms FORCE ROW LEVEL SECURITY;
-- Only the role owner (within functions) reads everything; no policy of the app passes through it.
CREATE POLICY definer_read ON dados.clean_rooms FOR SELECT TO dados_owner USING (true);
CREATE POLICY definer_touch ON dados.clean_rooms FOR UPDATE TO dados_owner USING (true) WITH CHECK (true);
CREATE POLICY room_read ON dados.clean_rooms FOR SELECT TO datacube_app
 USING (owner_tenant_id = nullif(current_setting('app.tenant_id', true), '') OR dados.clean_room_member(room_id));
CREATE POLICY room_create ON dados.clean_rooms FOR INSERT TO datacube_app
 WITH CHECK (owner_tenant_id = nullif(current_setting('app.tenant_id', true), '') AND created_by_tenant_id = nullif(current_setting('app.tenant_id', true), '') AND NOT sealed);
-- Only the tenant owner changes the room; the clean_room_owner_check trigger validates the new owner.
CREATE POLICY room_change ON dados.clean_rooms FOR UPDATE TO datacube_app
 USING (owner_tenant_id = nullif(current_setting('app.tenant_id', true), ''))
 WITH CHECK (true);

ALTER TABLE dados.clean_room_collaborators ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.clean_room_collaborators FORCE ROW LEVEL SECURITY;
CREATE POLICY definer_read ON dados.clean_room_collaborators FOR SELECT TO dados_owner USING (true);
-- Sees the invitation itself; the other collaborators only after accepting.
CREATE POLICY collaborator_read ON dados.clean_room_collaborators FOR SELECT TO datacube_app
 USING (tenant_id = nullif(current_setting('app.tenant_id', true), '') OR dados.clean_room_active(room_id));
-- New line only by the tenant owner, while the room is not sealed (creation): the active creator and guests.
CREATE POLICY collaborator_create ON dados.clean_room_collaborators FOR INSERT TO datacube_app
 WITH CHECK (dados.clean_room_owner(room_id) AND NOT dados.clean_room_sealed(room_id)
  AND ((role = 'creator' AND state = 'active' AND tenant_id = nullif(current_setting('app.tenant_id', true), '')) OR (role = 'collaborator' AND state = 'invited')));
-- The guest accepts his own invitation and nothing else.
CREATE POLICY collaborator_change ON dados.clean_room_collaborators FOR UPDATE TO datacube_app
 USING (tenant_id = nullif(current_setting('app.tenant_id', true), '') AND state = 'invited')
 WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '') AND state = 'active');
-- Refuse or leave (owner does not leave: deletes the room or passes the owner); the owner only removes the lines after deleting the room.
CREATE POLICY collaborator_leave ON dados.clean_room_collaborators FOR DELETE TO datacube_app
 USING ((tenant_id = nullif(current_setting('app.tenant_id', true), '') AND NOT dados.clean_room_owner(room_id))
  OR (dados.clean_room_owner(room_id) AND dados.clean_room_gone(room_id)));

ALTER TABLE dados.clean_room_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.clean_room_assets FORCE ROW LEVEL SECURITY;
CREATE POLICY asset_read ON dados.clean_room_assets FOR SELECT TO datacube_app
 USING (dados.clean_room_active(room_id));
CREATE POLICY asset_create ON dados.clean_room_assets FOR INSERT TO datacube_app
 WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '') AND dados.clean_room_active(room_id));
CREATE POLICY asset_change ON dados.clean_room_assets FOR UPDATE TO datacube_app
 USING (tenant_id = nullif(current_setting('app.tenant_id', true), '') AND dados.clean_room_active(room_id))
 WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '') AND dados.clean_room_active(room_id));
CREATE POLICY asset_remove ON dados.clean_room_assets FOR DELETE TO datacube_app
 USING ((tenant_id = nullif(current_setting('app.tenant_id', true), '') AND dados.clean_room_active(room_id))
  OR (dados.clean_room_owner(room_id) AND dados.clean_room_gone(room_id)));

ALTER TABLE dados.clean_room_asset_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.clean_room_asset_sources FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.clean_room_asset_sources TO datacube_app
 USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
 WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

ALTER TABLE dados.clean_room_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.clean_room_events FORCE ROW LEVEL SECURITY;
CREATE POLICY event_read ON dados.clean_room_events FOR SELECT TO datacube_app
 USING (dados.clean_room_active(room_id));
CREATE POLICY event_create ON dados.clean_room_events FOR INSERT TO datacube_app
 WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '') AND dados.clean_room_member(room_id));

ALTER TABLE dados.clean_room_directory ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.clean_room_directory FORCE ROW LEVEL SECURITY;
CREATE POLICY definer_read ON dados.clean_room_directory FOR SELECT TO dados_owner USING (true);
-- The app only reads the line itself; finding another tenant is by the exact search function.
CREATE POLICY directory_read ON dados.clean_room_directory FOR SELECT TO datacube_app
 USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
CREATE POLICY directory_create ON dados.clean_room_directory FOR INSERT TO datacube_app
 WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

GRANT SELECT, INSERT ON dados.clean_rooms, dados.clean_room_collaborators, dados.clean_room_assets, dados.clean_room_asset_sources, dados.clean_room_events, dados.clean_room_directory TO datacube_app;
GRANT UPDATE (owner_tenant_id, owner_subject_id, owner_kind, owner_alias, sealed, state, revision, updated_at, deleted_at) ON dados.clean_rooms TO datacube_app;
GRANT UPDATE (workspace_id, state, accepted_by, accepted_at) ON dados.clean_room_collaborators TO datacube_app;
GRANT DELETE ON dados.clean_room_collaborators TO datacube_app;
GRANT UPDATE (columns, partitioned, revision, updated_at) ON dados.clean_room_assets TO datacube_app;
GRANT DELETE ON dados.clean_room_assets TO datacube_app;
RESET ROLE;
