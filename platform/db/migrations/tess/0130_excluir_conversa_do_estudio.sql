-- DAT-217: Delete Agent Studio conversation on screen. Passes the forgetful ledger: the line exits in the same transaction and a later
-- recording (or the rest of a previous backup, which reapplies the ledger) does not bring it back. Additive: No talk today changes.
SET LOCAL ROLE tess_owner;
GRANT DELETE ON tess.studio_sessions TO datacube_app;
CREATE FUNCTION tess.studio_session_from_ledger() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF NEW.resource_kind='studio-session' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('tess-content'||chr(10)||NEW.tenant_id||chr(10)||NEW.workspace_id||chr(10)||NEW.resource_kind||chr(10)||NEW.resource_id,0));
    DELETE FROM tess.studio_sessions WHERE tenant_id=NEW.tenant_id AND workspace_id=NEW.workspace_id AND session_id=NEW.resource_id;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION tess.studio_session_from_ledger() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tess.studio_session_from_ledger() TO datacube_app;
CREATE FUNCTION tess.studio_session_not_deleted() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('tess-content'||chr(10)||NEW.tenant_id||chr(10)||NEW.workspace_id||chr(10)||'studio-session'||chr(10)||NEW.session_id,0));
  IF EXISTS (SELECT 1 FROM fundacao.deletion_ledger l WHERE l.tenant_id=NEW.tenant_id AND l.workspace_id=NEW.workspace_id AND l.resource_kind='studio-session' AND l.resource_id=NEW.session_id) THEN
    RAISE EXCEPTION 'tess tombstone' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION tess.studio_session_not_deleted() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tess.studio_session_not_deleted() TO datacube_app;
CREATE TRIGGER tess_studio_session_not_deleted BEFORE INSERT OR UPDATE ON tess.studio_sessions FOR EACH ROW EXECUTE FUNCTION tess.studio_session_not_deleted();
RESET ROLE;
CREATE TRIGGER tess_studio_session_ledger BEFORE INSERT ON fundacao.deletion_ledger FOR EACH ROW EXECUTE FUNCTION tess.studio_session_from_ledger();
