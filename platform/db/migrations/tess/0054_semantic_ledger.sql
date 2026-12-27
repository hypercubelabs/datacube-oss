-- DAT-177 / T5 (RC6): Forgetting a font takes the snippets and embeddings derived from it. The trigger rotates to each line of the ledger; as
-- backup reapplies the ledger before releasing the read (reapplyLedger), the forgotten content does not resurrect after a restor.
CREATE FUNCTION tess.semantic_from_ledger() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  DELETE FROM tess.semantic_chunks WHERE tenant_id=NEW.tenant_id AND workspace_id=NEW.workspace_id
    AND body->'origin'->>'kind'=NEW.resource_kind AND body->'origin'->>'id'=NEW.resource_id;
  RETURN NEW;
END $$;
ALTER FUNCTION tess.semantic_from_ledger() OWNER TO tess_owner;
REVOKE ALL ON FUNCTION tess.semantic_from_ledger() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tess.semantic_from_ledger() TO datacube_app;
CREATE TRIGGER tess_semantic_ledger BEFORE INSERT ON fundacao.deletion_ledger FOR EACH ROW EXECUTE FUNCTION tess.semantic_from_ledger();
