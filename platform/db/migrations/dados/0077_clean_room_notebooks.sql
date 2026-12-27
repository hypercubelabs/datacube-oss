-- CAT-08 (slice 2): Clean Room notebooks with versions, single executable and approval of all. Nothing performs here (executing is the slice 3).
-- As in Databricks: Any contributor adds a notebook and designates an executable (active co-worker); all other active collaborators, apart from the author, approve
-- the exact version before execution. Editing the content or exchanging the executable creates another version and zeros the approvals (each version has its own revisions).
-- Up to 10 versions per notebook and 10 revisions per contributor in each version (rejecting is never blocked by the limit). Only the latest version is revised.
-- The ATIVOS employees read the code because they need to review it; the outstanding guest and the outside tenant read nothing (RLS by clean_room_active).
-- auto-aprovation Rule: Each contributor can approve versions of an author alone (or anyone) whose executor is what he has named.
SET LOCAL ROLE dados_owner;

-- P3 of the slice 1: the function only acts for collaborator ATIVO (the guest who refuses does not go up the review).
CREATE OR REPLACE FUNCTION dados.clean_room_touch(p_room uuid) RETURNS void LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ UPDATE dados.clean_rooms r SET revision = r.revision + 1, updated_at = clock_timestamp() WHERE r.room_id = p_room AND r.deleted_at IS NULL
  AND EXISTS (SELECT 1 FROM dados.clean_room_collaborators c WHERE c.room_id = p_room AND c.tenant_id = nullif(current_setting('app.tenant_id', true), '') AND c.state = 'active') $$;

ALTER TABLE dados.clean_room_events DROP CONSTRAINT clean_room_events_kind_check;
ALTER TABLE dados.clean_room_events ADD CONSTRAINT clean_room_events_kind_check CHECK (kind IN ('room_created','collaborator_invited','collaborator_accepted','asset_added','asset_revised','asset_removed','collaborator_declined','collaborator_left','owner_changed','room_deleted','room_expired','notebook_added','version_created','review_submitted','notebook_removed','auto_approval_changed'));

CREATE TABLE dados.clean_room_notebooks (
 room_id uuid NOT NULL REFERENCES dados.clean_rooms(room_id),
 notebook_id uuid NOT NULL,
 name text NOT NULL CHECK (name ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$'),
 author_tenant_id fundacao.identifier NOT NULL,
 author_subject_id fundacao.identifier NOT NULL,
 current_version integer NOT NULL DEFAULT 1 CHECK (current_version BETWEEN 1 AND 10),
 revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY (room_id, notebook_id)
);
CREATE UNIQUE INDEX clean_room_notebook_name ON dados.clean_room_notebooks (room_id, lower(name));
-- The content lives in the actual version (text, up to 256 KiB): no file of the author's workspace is exposed to other tenants.
CREATE TABLE dados.clean_room_notebook_versions (
 room_id uuid NOT NULL,
 notebook_id uuid NOT NULL,
 version_no integer NOT NULL CHECK (version_no BETWEEN 1 AND 10),
 language text NOT NULL CHECK (language IN ('python','sql')),
 content text NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 262144),
 content_digest text NOT NULL CHECK (content_digest ~ '^sha256:[a-f0-9]{64}$'),
 executor_tenant_id fundacao.identifier NOT NULL,
 created_by_tenant_id fundacao.identifier NOT NULL,
 created_by fundacao.identifier NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY (room_id, notebook_id, version_no),
 FOREIGN KEY (room_id, notebook_id) REFERENCES dados.clean_room_notebooks(room_id, notebook_id) ON DELETE CASCADE
);
CREATE TABLE dados.clean_room_notebook_reviews (
 room_id uuid NOT NULL,
 notebook_id uuid NOT NULL,
 version_no integer NOT NULL,
 tenant_id fundacao.identifier NOT NULL,
 review_no integer NOT NULL CHECK (review_no > 0),
 decision text NOT NULL CHECK (decision IN ('approve','reject')),
 comment text CHECK (comment IS NULL OR char_length(comment) BETWEEN 1 AND 2000),
 auto boolean NOT NULL DEFAULT false,
 subject_id fundacao.identifier,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY (room_id, notebook_id, version_no, tenant_id, review_no),
 FOREIGN KEY (room_id, notebook_id, version_no) REFERENCES dados.clean_room_notebook_versions(room_id, notebook_id, version_no) ON DELETE CASCADE,
 CHECK (auto = (subject_id IS NULL))
);
CREATE TABLE dados.clean_room_auto_approvals (
 room_id uuid NOT NULL REFERENCES dados.clean_rooms(room_id),
 tenant_id fundacao.identifier NOT NULL,
 author_tenant_id fundacao.identifier,
 runner_tenant_id fundacao.identifier NOT NULL,
 created_by fundacao.identifier NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY (room_id, tenant_id)
);

-- The version executable needs to be active collaborator of the room (validated from within, without depending on the app).
CREATE FUNCTION dados.clean_room_notebook_version_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM dados.clean_room_collaborators c WHERE c.room_id = NEW.room_id AND c.tenant_id = NEW.executor_tenant_id AND c.state = 'active') THEN
  RAISE EXCEPTION 'o executor precisa ser colaborador ativo da clean room' USING ERRCODE = '42501';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION dados.clean_room_notebook_version_guard() FROM PUBLIC;
CREATE TRIGGER clean_room_notebook_version_check BEFORE INSERT ON dados.clean_room_notebook_versions FOR EACH ROW EXECUTE FUNCTION dados.clean_room_notebook_version_guard();
CREATE FUNCTION dados.clean_room_auto_approval_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM dados.clean_room_collaborators c WHERE c.room_id = NEW.room_id AND c.tenant_id = NEW.runner_tenant_id AND c.state = 'active')
  OR (NEW.author_tenant_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM dados.clean_room_collaborators c WHERE c.room_id = NEW.room_id AND c.tenant_id = NEW.author_tenant_id AND c.state = 'active'))
  OR NEW.author_tenant_id = NEW.tenant_id THEN
  RAISE EXCEPTION 'regra de auto-aprovação inválida' USING ERRCODE = '42501';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION dados.clean_room_auto_approval_guard() FROM PUBLIC;
CREATE TRIGGER clean_room_auto_approval_check BEFORE INSERT OR UPDATE ON dados.clean_room_auto_approvals FOR EACH ROW EXECUTE FUNCTION dados.clean_room_auto_approval_guard();

-- The author of the version records, on behalf of the employees who have rule, the automatic approvals of that version (only the current one, only the author of the session).
-- Only applies to the version created NESTA transaction (xmin of the line = current transaction): a rule created after never approves old version.
CREATE FUNCTION dados.clean_room_apply_auto_approvals(p_room uuid, p_notebook uuid, p_version integer) RETURNS integer LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ WITH done AS (
 INSERT INTO dados.clean_room_notebook_reviews(room_id, notebook_id, version_no, tenant_id, review_no, decision, auto)
 SELECT v.room_id, v.notebook_id, v.version_no, a.tenant_id, 1, 'approve', true
 FROM dados.clean_room_notebooks n
 JOIN dados.clean_room_notebook_versions v ON v.room_id = n.room_id AND v.notebook_id = n.notebook_id AND v.version_no = n.current_version
 JOIN dados.clean_room_auto_approvals a ON a.room_id = n.room_id
 JOIN dados.clean_room_collaborators c ON c.room_id = a.room_id AND c.tenant_id = a.tenant_id AND c.state = 'active'
 WHERE n.room_id = p_room AND n.notebook_id = p_notebook AND v.version_no = p_version
  AND n.author_tenant_id = nullif(current_setting('app.tenant_id', true), '')
  AND a.tenant_id <> n.author_tenant_id AND a.runner_tenant_id = v.executor_tenant_id
  AND (a.author_tenant_id IS NULL OR a.author_tenant_id = n.author_tenant_id)
  AND v.xmin::text::bigint = (txid_current() % 4294967296)
  AND dados.clean_room_active(p_room)
 RETURNING 1) SELECT count(*)::integer FROM done $$;
REVOKE ALL ON FUNCTION dados.clean_room_apply_auto_approvals(uuid, uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dados.clean_room_apply_auto_approvals(uuid, uuid, integer) TO datacube_app;

ALTER TABLE dados.clean_room_notebooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.clean_room_notebooks FORCE ROW LEVEL SECURITY;
ALTER TABLE dados.clean_room_notebook_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.clean_room_notebook_versions FORCE ROW LEVEL SECURITY;
ALTER TABLE dados.clean_room_notebook_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.clean_room_notebook_reviews FORCE ROW LEVEL SECURITY;
ALTER TABLE dados.clean_room_auto_approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.clean_room_auto_approvals FORCE ROW LEVEL SECURITY;
-- Schematic owner reading (the above functions) and insertion of automatic approvals.
CREATE POLICY definer_read ON dados.clean_room_notebooks FOR SELECT TO dados_owner USING (true);
CREATE POLICY definer_read ON dados.clean_room_notebook_versions FOR SELECT TO dados_owner USING (true);
CREATE POLICY definer_read ON dados.clean_room_notebook_reviews FOR SELECT TO dados_owner USING (true);
CREATE POLICY definer_read ON dados.clean_room_auto_approvals FOR SELECT TO dados_owner USING (true);
CREATE POLICY definer_auto ON dados.clean_room_notebook_reviews FOR INSERT TO dados_owner WITH CHECK (auto);

CREATE POLICY notebook_read ON dados.clean_room_notebooks FOR SELECT TO datacube_app USING (dados.clean_room_active(room_id));
CREATE POLICY notebook_create ON dados.clean_room_notebooks FOR INSERT TO datacube_app
 WITH CHECK (author_tenant_id = nullif(current_setting('app.tenant_id', true), '') AND dados.clean_room_active(room_id));
CREATE POLICY notebook_change ON dados.clean_room_notebooks FOR UPDATE TO datacube_app
 USING (author_tenant_id = nullif(current_setting('app.tenant_id', true), '') AND dados.clean_room_active(room_id))
 WITH CHECK (author_tenant_id = nullif(current_setting('app.tenant_id', true), '') AND dados.clean_room_active(room_id));
-- The author or the room owner removes the notebook (versions and revisions come out in cascade).
CREATE POLICY notebook_remove ON dados.clean_room_notebooks FOR DELETE TO datacube_app
 USING ((author_tenant_id = nullif(current_setting('app.tenant_id', true), '') AND dados.clean_room_active(room_id)) OR dados.clean_room_owner(room_id));

CREATE POLICY version_read ON dados.clean_room_notebook_versions FOR SELECT TO datacube_app USING (dados.clean_room_active(room_id));
CREATE POLICY version_create ON dados.clean_room_notebook_versions FOR INSERT TO datacube_app
 WITH CHECK (created_by_tenant_id = nullif(current_setting('app.tenant_id', true), '') AND dados.clean_room_active(room_id)
  AND EXISTS (SELECT 1 FROM dados.clean_room_notebooks n WHERE n.room_id = clean_room_notebook_versions.room_id AND n.notebook_id = clean_room_notebook_versions.notebook_id
   AND n.author_tenant_id = nullif(current_setting('app.tenant_id', true), '')));

CREATE POLICY review_read ON dados.clean_room_notebook_reviews FOR SELECT TO datacube_app USING (dados.clean_room_active(room_id));
CREATE POLICY review_create ON dados.clean_room_notebook_reviews FOR INSERT TO datacube_app
 WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '') AND NOT auto AND dados.clean_room_active(room_id)
  AND EXISTS (SELECT 1 FROM dados.clean_room_notebooks n WHERE n.room_id = clean_room_notebook_reviews.room_id AND n.notebook_id = clean_room_notebook_reviews.notebook_id
   AND n.current_version = clean_room_notebook_reviews.version_no));
CREATE POLICY review_remove ON dados.clean_room_notebook_reviews FOR DELETE TO datacube_app
 USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

-- Each collaborator sees and manages only the rule itself.
CREATE POLICY rule_own ON dados.clean_room_auto_approvals TO datacube_app
 USING (tenant_id = nullif(current_setting('app.tenant_id', true), '') AND dados.clean_room_active(room_id))
 WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '') AND dados.clean_room_active(room_id));

-- By deleting the room, the owner clears everyone's rules.
CREATE POLICY rule_gone ON dados.clean_room_auto_approvals FOR DELETE TO datacube_app
 USING (dados.clean_room_owner(room_id) AND dados.clean_room_gone(room_id));

GRANT SELECT, INSERT ON dados.clean_room_notebooks, dados.clean_room_notebook_versions, dados.clean_room_notebook_reviews TO datacube_app;
GRANT SELECT, INSERT, DELETE ON dados.clean_room_auto_approvals TO datacube_app;
GRANT UPDATE (author_tenant_id, runner_tenant_id) ON dados.clean_room_auto_approvals TO datacube_app;
GRANT UPDATE (current_version, revision, updated_at) ON dados.clean_room_notebooks TO datacube_app;
GRANT DELETE ON dados.clean_room_notebooks, dados.clean_room_notebook_reviews TO datacube_app;
RESET ROLE;
