SET LOCAL ROLE transformacao_owner;
ALTER TABLE transformacao.declarative_updates ADD COLUMN initiator jsonb;
ALTER TABLE transformacao.declarative_updates ADD COLUMN compute_pool_id fundacao.identifier;
CREATE FUNCTION transformacao.preserve_declarative_execution_context() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (NEW.pipeline_id,NEW.definition,NEW.principal,NEW.initiator,NEW.compute_pool_id,NEW.full_refresh)
 IS DISTINCT FROM (OLD.pipeline_id,OLD.definition,OLD.principal,OLD.initiator,OLD.compute_pool_id,OLD.full_refresh) THEN
   RAISE EXCEPTION 'contexto da atualização é imutável';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER preserve_declarative_execution_context BEFORE UPDATE ON transformacao.declarative_updates
 FOR EACH ROW EXECUTE FUNCTION transformacao.preserve_declarative_execution_context();
RESET ROLE;
