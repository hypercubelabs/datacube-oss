-- DAT-101 J-B: Capture and block of notebook advancement coordinated by Jobs.
SET LOCAL ROLE transformacao_owner;
ALTER TABLE transformacao.notebook_executions ADD COLUMN principal jsonb;
ALTER TABLE transformacao.notebook_executions ADD COLUMN stop_requested boolean NOT NULL DEFAULT false;
CREATE FUNCTION transformacao.preserve_notebook_execution_context() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE old_cell jsonb; new_cell jsonb; idx integer;
BEGIN
 IF (NEW.notebook_id,NEW.subject_id,NEW.principal) IS DISTINCT FROM (OLD.notebook_id,OLD.subject_id,OLD.principal)
    OR (OLD.stop_requested AND NOT NEW.stop_requested) OR jsonb_array_length(NEW.plan)<>jsonb_array_length(OLD.plan) THEN
   RAISE EXCEPTION 'contexto de execução do notebook é imutável';
 END IF;
 FOR idx IN 0..jsonb_array_length(OLD.plan)-1 LOOP
   old_cell := (OLD.plan->idx)-'runId'-'specDigest';
   new_cell := (NEW.plan->idx)-'runId'-'specDigest';
   IF old_cell IS DISTINCT FROM new_cell THEN RAISE EXCEPTION 'plano do notebook é imutável'; END IF;
 END LOOP;
 RETURN NEW;
END $$;
CREATE TRIGGER preserve_notebook_execution_context BEFORE UPDATE ON transformacao.notebook_executions
 FOR EACH ROW EXECUTE FUNCTION transformacao.preserve_notebook_execution_context();
RESET ROLE;
