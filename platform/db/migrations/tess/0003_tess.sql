-- DAT-44: Immutable versions, private conversation and receipt reserved before the call to the model.
SET LOCAL ROLE tess_owner;
CREATE TABLE tess.agents (
  tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
  agent_id fundacao.identifier NOT NULL, revision integer NOT NULL CHECK (revision > 0),
  body jsonb NOT NULL CHECK (jsonb_typeof(body)='object'),
  PRIMARY KEY (tenant_id, workspace_id, agent_id, revision)
);
CREATE TABLE tess.tools (
  tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
  tool_id fundacao.identifier NOT NULL, revision integer NOT NULL CHECK (revision > 0),
  capability text NOT NULL CHECK (capability IN ('read','propose_action')),
  PRIMARY KEY (tenant_id, workspace_id, tool_id, revision)
);
CREATE TABLE tess.knowledge_chunks (
  tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
  document_id fundacao.identifier NOT NULL, revision integer NOT NULL CHECK (revision > 0),
  body jsonb NOT NULL CHECK (jsonb_typeof(body)='object'),
  PRIMARY KEY (tenant_id, workspace_id, document_id, revision)
);
CREATE TABLE tess.conversations (
  tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
  conversation_id fundacao.identifier NOT NULL, subject_id fundacao.identifier NOT NULL,
  body jsonb NOT NULL CHECK (jsonb_typeof(body)='object'), revision integer NOT NULL CHECK (revision > 0),
  PRIMARY KEY (tenant_id, workspace_id, conversation_id)
);
CREATE TABLE tess.agent_invocations (
  tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
  invocation_id fundacao.identifier NOT NULL, subject_id fundacao.identifier NOT NULL,
  conversation_id fundacao.identifier NOT NULL, idempotency_key text NOT NULL,
  input_digest text NOT NULL CHECK (input_digest ~ '^sha256:[a-f0-9]{64}$'),
  state text NOT NULL CHECK (state IN ('running','succeeded','failed')), body jsonb,
  PRIMARY KEY (tenant_id, workspace_id, invocation_id),
  UNIQUE (tenant_id, workspace_id, subject_id, idempotency_key),
  FOREIGN KEY (tenant_id, workspace_id, conversation_id) REFERENCES tess.conversations
);
-- A call interrupted needs inspection; referral does not repeat cost or proposal.
CREATE UNIQUE INDEX tess_conversation_running ON tess.agent_invocations (tenant_id,workspace_id,conversation_id) WHERE state='running';
ALTER TABLE tess.agents ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.agents FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.agents USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),''));
ALTER TABLE tess.tools ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.tools FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.tools USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),''));
ALTER TABLE tess.knowledge_chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.knowledge_chunks FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.knowledge_chunks USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),''));
ALTER TABLE tess.conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.conversations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.conversations USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),''));
ALTER TABLE tess.agent_invocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.agent_invocations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.agent_invocations USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT ON tess.agents,tess.tools,tess.knowledge_chunks,tess.conversations,tess.agent_invocations TO datacube_app;
GRANT UPDATE (body,revision) ON tess.conversations TO datacube_app;
GRANT UPDATE (body,state) ON tess.agent_invocations TO datacube_app;
RESET ROLE;

-- The full dump already includes these tables. Reapplying the ledger after restoring an old
-- dump purges the content even in ON CONFLICT; SECURITY INVOKER keeps the caller RLS.
GRANT DELETE ON tess.agents,tess.tools,tess.knowledge_chunks,tess.conversations,tess.agent_invocations TO datacube_app;
CREATE FUNCTION tess.content_from_ledger() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF NEW.resource_kind IN ('conversation','agent-invocation','agent','knowledge-chunk','tool') THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('tess-content'||chr(10)||NEW.tenant_id||chr(10)||NEW.workspace_id||chr(10)||NEW.resource_kind||chr(10)||NEW.resource_id,0));
  END IF;
  IF NEW.resource_kind='conversation' THEN
    DELETE FROM tess.agent_invocations WHERE tenant_id=NEW.tenant_id AND workspace_id=NEW.workspace_id AND conversation_id=NEW.resource_id;
    DELETE FROM tess.conversations WHERE tenant_id=NEW.tenant_id AND workspace_id=NEW.workspace_id AND conversation_id=NEW.resource_id;
  ELSIF NEW.resource_kind='agent-invocation' THEN
    DELETE FROM tess.agent_invocations WHERE tenant_id=NEW.tenant_id AND workspace_id=NEW.workspace_id AND invocation_id=NEW.resource_id;
  ELSIF NEW.resource_kind='agent' THEN
    DELETE FROM tess.agents WHERE tenant_id=NEW.tenant_id AND workspace_id=NEW.workspace_id AND agent_id=NEW.resource_id;
  ELSIF NEW.resource_kind='knowledge-chunk' THEN
    DELETE FROM tess.knowledge_chunks WHERE tenant_id=NEW.tenant_id AND workspace_id=NEW.workspace_id AND document_id=NEW.resource_id;
  ELSIF NEW.resource_kind='tool' THEN
    DELETE FROM tess.tools WHERE tenant_id=NEW.tenant_id AND workspace_id=NEW.workspace_id AND tool_id=NEW.resource_id;
  END IF;
  RETURN NEW;
END $$;
ALTER FUNCTION tess.content_from_ledger() OWNER TO tess_owner;
REVOKE ALL ON FUNCTION tess.content_from_ledger() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tess.content_from_ledger() TO datacube_app;
CREATE TRIGGER tess_content_ledger BEFORE INSERT ON fundacao.deletion_ledger FOR EACH ROW EXECUTE FUNCTION tess.content_from_ledger();

-- The same lock of the ledger closes insertion/update concurrent with the purge.
CREATE FUNCTION tess.content_not_deleted() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE target_kind text; target_id text;
BEGIN
  CASE TG_TABLE_NAME
    WHEN 'agents' THEN target_kind:='agent'; target_id:=NEW.agent_id;
    WHEN 'tools' THEN target_kind:='tool'; target_id:=NEW.tool_id;
    WHEN 'knowledge_chunks' THEN target_kind:='knowledge-chunk'; target_id:=NEW.document_id;
    WHEN 'conversations' THEN target_kind:='conversation'; target_id:=NEW.conversation_id;
    WHEN 'agent_invocations' THEN target_kind:='agent-invocation'; target_id:=NEW.invocation_id;
  END CASE;
  PERFORM pg_advisory_xact_lock(hashtextextended('tess-content'||chr(10)||NEW.tenant_id||chr(10)||NEW.workspace_id||chr(10)||target_kind||chr(10)||target_id,0));
  IF EXISTS (SELECT 1 FROM fundacao.deletion_ledger l WHERE l.tenant_id=NEW.tenant_id AND l.workspace_id=NEW.workspace_id AND l.resource_kind=target_kind AND l.resource_id=target_id) THEN
    RAISE EXCEPTION 'tess tombstone' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
ALTER FUNCTION tess.content_not_deleted() OWNER TO tess_owner;
REVOKE ALL ON FUNCTION tess.content_not_deleted() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tess.content_not_deleted() TO datacube_app;
CREATE TRIGGER tess_agent_not_deleted BEFORE INSERT ON tess.agents FOR EACH ROW EXECUTE FUNCTION tess.content_not_deleted();
CREATE TRIGGER tess_tool_not_deleted BEFORE INSERT ON tess.tools FOR EACH ROW EXECUTE FUNCTION tess.content_not_deleted();
CREATE TRIGGER tess_document_not_deleted BEFORE INSERT ON tess.knowledge_chunks FOR EACH ROW EXECUTE FUNCTION tess.content_not_deleted();
CREATE TRIGGER tess_conversation_not_deleted BEFORE INSERT OR UPDATE ON tess.conversations FOR EACH ROW EXECUTE FUNCTION tess.content_not_deleted();
CREATE TRIGGER tess_invocation_not_deleted BEFORE INSERT OR UPDATE ON tess.agent_invocations FOR EACH ROW EXECUTE FUNCTION tess.content_not_deleted();
