-- The pool belongs to the invocation; canceling prevents any further concurrent advance.
SET LOCAL ROLE transformacao_owner;
ALTER TABLE transformacao.pipeline_executions
  ADD COLUMN compute_pool_id fundacao.identifier,
  ADD COLUMN stop_requested boolean NOT NULL DEFAULT false;
GRANT UPDATE(stop_requested) ON transformacao.pipeline_executions TO datacube_app;
CREATE FUNCTION transformacao.preserve_execution_settings() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.compute_pool_id IS DISTINCT FROM OLD.compute_pool_id
    OR NEW.run_as IS DISTINCT FROM OLD.run_as
    OR NEW.subject_id IS DISTINCT FROM OLD.subject_id
    OR (OLD.stop_requested AND NOT NEW.stop_requested) THEN
    RAISE EXCEPTION 'configuração da invocação imutável';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER preserve_execution_settings BEFORE UPDATE ON transformacao.pipeline_executions
  FOR EACH ROW EXECUTE FUNCTION transformacao.preserve_execution_settings();
RESET ROLE;
