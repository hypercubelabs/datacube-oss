-- DAT-177 / T5: Delete agent chat (Tess Agents) on the screen. Passes the forgetful ledger: the line exits in the same transaction and a
-- later recording (or the rest of a previous backup, which reapplies the ledger) does not bring it back.
GRANT DELETE ON tess.genie_conversations TO datacube_app;
CREATE FUNCTION tess.genie_conversation_from_ledger() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF NEW.resource_kind='tess-agent-conversation' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('tess-content'||chr(10)||NEW.tenant_id||chr(10)||NEW.workspace_id||chr(10)||NEW.resource_kind||chr(10)||NEW.resource_id,0));
    DELETE FROM tess.genie_conversations WHERE tenant_id=NEW.tenant_id AND workspace_id=NEW.workspace_id AND conversation_id=NEW.resource_id;
  END IF;
  RETURN NEW;
END $$;
ALTER FUNCTION tess.genie_conversation_from_ledger() OWNER TO tess_owner;
REVOKE ALL ON FUNCTION tess.genie_conversation_from_ledger() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tess.genie_conversation_from_ledger() TO datacube_app;
CREATE TRIGGER tess_genie_conversation_ledger BEFORE INSERT ON fundacao.deletion_ledger FOR EACH ROW EXECUTE FUNCTION tess.genie_conversation_from_ledger();

CREATE FUNCTION tess.genie_conversation_not_deleted() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('tess-content'||chr(10)||NEW.tenant_id||chr(10)||NEW.workspace_id||chr(10)||'tess-agent-conversation'||chr(10)||NEW.conversation_id,0));
  IF EXISTS (SELECT 1 FROM fundacao.deletion_ledger l WHERE l.tenant_id=NEW.tenant_id AND l.workspace_id=NEW.workspace_id AND l.resource_kind='tess-agent-conversation' AND l.resource_id=NEW.conversation_id) THEN
    RAISE EXCEPTION 'tess tombstone' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
ALTER FUNCTION tess.genie_conversation_not_deleted() OWNER TO tess_owner;
REVOKE ALL ON FUNCTION tess.genie_conversation_not_deleted() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tess.genie_conversation_not_deleted() TO datacube_app;
CREATE TRIGGER tess_genie_conversation_not_deleted BEFORE INSERT OR UPDATE ON tess.genie_conversations FOR EACH ROW EXECUTE FUNCTION tess.genie_conversation_not_deleted();
