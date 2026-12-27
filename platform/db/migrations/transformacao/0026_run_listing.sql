-- Old history does not earn invented end times or origin.
SET LOCAL ROLE transformacao_owner;
ALTER TABLE transformacao.pipeline_executions ADD COLUMN finished_at timestamptz;
ALTER TABLE transformacao.pipeline_executions ADD COLUMN failure_code text;
ALTER TABLE transformacao.pipeline_executions ADD COLUMN display_name text;
ALTER TABLE transformacao.pipeline_executions ADD COLUMN launch_trigger text CHECK (launch_trigger IN ('manual','api'));
ALTER TABLE transformacao.declarative_updates ADD COLUMN launch_trigger text CHECK (launch_trigger IN ('manual','api'));
CREATE FUNCTION transformacao.finish_pipeline_execution() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.state <> 'running' AND OLD.state = 'running' THEN NEW.finished_at := clock_timestamp(); END IF;
  IF NEW.state = 'running' AND OLD.state <> 'running' THEN NEW.finished_at := NULL; NEW.failure_code := NULL; END IF;
  IF (NEW.launch_trigger,NEW.display_name) IS DISTINCT FROM (OLD.launch_trigger,OLD.display_name) THEN RAISE EXCEPTION 'immutable listing origin'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER finish_pipeline_execution BEFORE UPDATE ON transformacao.pipeline_executions FOR EACH ROW EXECUTE FUNCTION transformacao.finish_pipeline_execution();
GRANT UPDATE(failure_code) ON transformacao.pipeline_executions TO datacube_app;
RESET ROLE;
