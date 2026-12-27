SET LOCAL ROLE jobs_owner;
ALTER TABLE jobs.job_runs ADD COLUMN request_digest text;
ALTER TABLE jobs.job_runs ADD COLUMN repair_number integer NOT NULL DEFAULT 0 CHECK(repair_number>=0);
ALTER TABLE jobs.job_runs ADD COLUMN repair_context jsonb;
ALTER TABLE jobs.job_runs ADD COLUMN cycle_started_at timestamptz;
CREATE TABLE jobs.run_repairs (
 tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL, run_id fundacao.identifier NOT NULL,
 number integer NOT NULL CHECK(number>0), context jsonb NOT NULL CHECK(jsonb_typeof(context)='object'),
 previous jsonb NOT NULL CHECK(jsonb_typeof(previous)='object'),
 PRIMARY KEY(tenant_id,workspace_id,run_id,number),
 FOREIGN KEY(tenant_id,workspace_id,run_id) REFERENCES jobs.job_runs
);
ALTER TABLE jobs.run_repairs ENABLE ROW LEVEL SECURITY;
ALTER TABLE jobs.run_repairs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON jobs.run_repairs TO datacube_app,jobs_owner
 USING(tenant_id=nullif(current_setting('app.tenant_id',true),''))
 WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT ON jobs.run_repairs TO datacube_app;
GRANT UPDATE(repair_number,repair_context,cycle_started_at) ON jobs.job_runs TO datacube_app;
ALTER TABLE jobs.task_attempts ADD COLUMN repair_number integer NOT NULL DEFAULT 0 CHECK(repair_number>=0);
CREATE FUNCTION jobs.preserve_repair_context() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (NEW.definition,NEW.request_digest,NEW.created_at,NEW.expected_revision,NEW.occurrence,NEW.trigger,NEW.scheduled_for)
   IS DISTINCT FROM (OLD.definition,OLD.request_digest,OLD.created_at,OLD.expected_revision,OLD.occurrence,OLD.trigger,OLD.scheduled_for)
   OR (OLD.started_at IS NOT NULL AND NEW.started_at IS DISTINCT FROM OLD.started_at) THEN
   RAISE EXCEPTION 'origem da execução é imutável';
 END IF;
 IF (NEW.repair_number,NEW.repair_context) IS DISTINCT FROM (OLD.repair_number,OLD.repair_context) THEN
   IF NEW.repair_number<>OLD.repair_number+1 OR OLD.state NOT IN ('failed','canceled','timed_out','succeeded_with_failures')
     OR NOT EXISTS(SELECT 1 FROM jobs.run_repairs p WHERE p.tenant_id=NEW.tenant_id AND p.workspace_id=NEW.workspace_id AND p.run_id=NEW.run_id AND p.number=NEW.repair_number
       AND p.context=NEW.repair_context AND p.previous=jsonb_build_object('state',OLD.state,'tasks',OLD.tasks,'failureCode',OLD.failure_code,'startedAt',coalesce(OLD.cycle_started_at,OLD.started_at),'finishedAt',OLD.finished_at,'cancelRequestedAt',OLD.cancel_requested_at,'stopReason',OLD.stop_reason)) THEN
     RAISE EXCEPTION 'reparo exige histórico imutável do ciclo anterior';
   END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER preserve_repair_context BEFORE UPDATE ON jobs.job_runs FOR EACH ROW EXECUTE FUNCTION jobs.preserve_repair_context();
ALTER TABLE jobs.job_runs DROP CONSTRAINT job_runs_state_check;
ALTER TABLE jobs.job_runs ADD CONSTRAINT job_runs_state_check CHECK(state IN ('queued','skipped','running','succeeded','succeeded_with_failures','failed','canceled','timed_out'));
ALTER TABLE jobs.job_runs DROP CONSTRAINT job_runs_failure_state;
ALTER TABLE jobs.job_runs ADD CONSTRAINT job_runs_failure_state CHECK(failure_code IS NULL OR state IN ('failed','succeeded_with_failures') OR (state='running' AND stop_reason='policy_revoked' AND cancel_requested_at IS NOT NULL));
RESET ROLE;
