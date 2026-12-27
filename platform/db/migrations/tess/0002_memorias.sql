-- DAT-25, ADR-15: one record per review. History in the same canonical storage.
SET LOCAL ROLE tess_owner;
CREATE TABLE tess.memories (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  memory_id fundacao.identifier NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  scope text NOT NULL CHECK (scope IN ('personal', 'project', 'workspace', 'object')),
  owner_subject_id fundacao.identifier NOT NULL,
  binding jsonb,
  text text NOT NULL CHECK (length(text) BETWEEN 1 AND 300),
  reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
  kind text NOT NULL CHECK (kind IN ('preference', 'decision', 'fact', 'person', 'recipe')),
  confidence double precision NOT NULL CHECK (confidence BETWEEN 0 AND 1),
  origins jsonb NOT NULL CHECK (jsonb_typeof(origins) = 'array' AND jsonb_array_length(origins) BETWEEN 1 AND 20),
  source_kind text NOT NULL CHECK (source_kind IN ('conversation', 'comment', 'mcp', 'manual')),
  state text NOT NULL CHECK (state IN ('active', 'pending', 'superseded')),
  approval_id fundacao.identifier,
  policy_version fundacao.identifier NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_used_at timestamptz,
  use_count integer NOT NULL DEFAULT 0 CHECK (use_count >= 0),
  search tsvector GENERATED ALWAYS AS (to_tsvector('portuguese'::regconfig, text || ' ' || reason)) STORED,
  PRIMARY KEY (tenant_id, workspace_id, memory_id, revision),
  CHECK ((scope IN ('project', 'object') AND binding IS NOT NULL AND binding ->> 'kind' = scope)
    OR (scope IN ('personal', 'workspace') AND binding IS NULL)),
  CHECK (scope = 'personal' OR state <> 'active' OR approval_id IS NOT NULL)
);
CREATE UNIQUE INDEX memories_one_active ON tess.memories (tenant_id, workspace_id, memory_id) WHERE state = 'active';
CREATE INDEX memories_text ON tess.memories USING gin(search);
CREATE INDEX memories_binding ON tess.memories (tenant_id, workspace_id, scope, (binding ->> 'id'));
ALTER TABLE tess.memories ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.memories FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.memories
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, DELETE ON tess.memories TO datacube_app;
GRANT UPDATE (state, approval_id, updated_at, last_used_at, use_count) ON tess.memories TO datacube_app;

CREATE TABLE tess.memory_approvals (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  approval_id fundacao.identifier NOT NULL,
  memory_id fundacao.identifier NOT NULL,
  revision integer NOT NULL,
  decision text NOT NULL CHECK (decision IN ('approve', 'reject')),
  subject_id fundacao.identifier NOT NULL,
  decided_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, approval_id),
  UNIQUE (tenant_id, workspace_id, memory_id, revision),
  FOREIGN KEY (tenant_id, workspace_id, memory_id, revision) REFERENCES tess.memories ON DELETE CASCADE
);
ALTER TABLE tess.memory_approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.memory_approvals FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.memory_approvals
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT ON tess.memory_approvals TO datacube_app;
RESET ROLE;

-- The existing restorare reapplys all ledger inputs by INSERT ... ON CONFLICT.
-- BEFORE INSERT runs even in conflict: repeat the ledger purges also an old incoherent dump.
-- SECURITY INVOKER: Migrator is already superuser in restor; datacube_app can only delete in the session tenant.
CREATE FUNCTION tess.forget_from_ledger() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF NEW.resource_kind = 'memory' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('memory' || chr(10) || NEW.tenant_id || chr(10) || NEW.workspace_id, 0));
    DELETE FROM tess.memories WHERE tenant_id = NEW.tenant_id AND workspace_id = NEW.workspace_id AND memory_id = NEW.resource_id;
  END IF;
  RETURN NEW;
END $$;
ALTER FUNCTION tess.forget_from_ledger() OWNER TO tess_owner;
REVOKE ALL ON FUNCTION tess.forget_from_ledger() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tess.forget_from_ledger() TO datacube_app;
CREATE TRIGGER memory_forget_ledger BEFORE INSERT ON fundacao.deletion_ledger FOR EACH ROW EXECUTE FUNCTION tess.forget_from_ledger();

CREATE FUNCTION tess.memory_not_forgotten() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('memory' || chr(10) || NEW.tenant_id || chr(10) || NEW.workspace_id, 0));
  IF EXISTS (SELECT 1 FROM fundacao.deletion_ledger WHERE tenant_id=NEW.tenant_id AND workspace_id=NEW.workspace_id AND resource_kind='memory' AND resource_id=NEW.memory_id) THEN
    RAISE EXCEPTION 'memory tombstone' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
ALTER FUNCTION tess.memory_not_forgotten() OWNER TO tess_owner;
REVOKE ALL ON FUNCTION tess.memory_not_forgotten() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tess.memory_not_forgotten() TO datacube_app;
CREATE TRIGGER memory_not_forgotten BEFORE INSERT ON tess.memories FOR EACH ROW EXECUTE FUNCTION tess.memory_not_forgotten();

-- Approval points to ESTA review and a decision of approval; arbitrary id does not activate shared memory.
CREATE FUNCTION tess.memory_approved() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF NEW.scope <> 'personal' AND NEW.state = 'active' AND NOT EXISTS (
    SELECT 1 FROM tess.memory_approvals a WHERE a.tenant_id=NEW.tenant_id AND a.workspace_id=NEW.workspace_id
      AND a.memory_id=NEW.memory_id AND a.revision=NEW.revision AND a.approval_id=NEW.approval_id AND a.decision='approve'
  ) THEN
    RAISE EXCEPTION 'memory approval required' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
ALTER FUNCTION tess.memory_approved() OWNER TO tess_owner;
REVOKE ALL ON FUNCTION tess.memory_approved() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tess.memory_approved() TO datacube_app;
CREATE TRIGGER memory_approved BEFORE INSERT OR UPDATE ON tess.memories FOR EACH ROW EXECUTE FUNCTION tess.memory_approved();
