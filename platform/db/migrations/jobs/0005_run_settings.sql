-- DAT-101 J-A: Executor and occurrence times do not depend on the live job review.
SET LOCAL ROLE jobs_owner;
ALTER TABLE jobs.jobs ADD COLUMN run_as_author jsonb;
ALTER TABLE jobs.jobs ADD COLUMN notification_author jsonb;
ALTER TABLE jobs.job_runs ADD COLUMN run_as_author jsonb;
ALTER TABLE jobs.job_runs ADD COLUMN notification_author jsonb;
ALTER TABLE jobs.job_runs ADD COLUMN run_as fundacao.identifier;
ALTER TABLE jobs.job_runs ADD COLUMN run_as_kind text CHECK (run_as_kind IN ('human','service'));
ALTER TABLE jobs.job_runs ADD COLUMN purpose text;
ALTER TABLE jobs.job_runs ADD COLUMN stop_reason text CHECK (stop_reason IN ('timeout','policy_revoked'));
ALTER TABLE jobs.job_runs ADD COLUMN started_at timestamptz;
ALTER TABLE jobs.job_runs ADD COLUMN notification_pending boolean NOT NULL DEFAULT false;
ALTER TABLE jobs.job_runs ADD COLUMN events jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(events)='object');
RESET ROLE;
UPDATE jobs.jobs SET run_as_author=jsonb_build_object('subjectId',owner_subject_id,'subjectKind',owner_kind,'purpose',purpose),notification_author=jsonb_build_object('subjectId',owner_subject_id,'subjectKind',owner_kind,'purpose',purpose);
UPDATE jobs.job_runs r SET run_as_author=j.run_as_author,notification_author=j.notification_author, run_as=r.owner_subject_id,run_as_kind=j.owner_kind,purpose=j.purpose,started_at=r.created_at
  FROM jobs.jobs j WHERE j.tenant_id=r.tenant_id AND j.workspace_id=r.workspace_id AND j.job_id=r.job_id;
SET LOCAL ROLE jobs_owner;
ALTER TABLE jobs.job_runs ALTER COLUMN run_as SET NOT NULL;
ALTER TABLE jobs.job_runs ALTER COLUMN run_as_kind SET NOT NULL;
ALTER TABLE jobs.job_runs ALTER COLUMN purpose SET NOT NULL;
ALTER TABLE jobs.job_runs DROP CONSTRAINT job_runs_state_check;
ALTER TABLE jobs.job_runs ADD CONSTRAINT job_runs_state_check CHECK (state IN ('queued','skipped','running','succeeded','failed','canceled','timed_out'));
-- Name of the 0001 constraint confirmed in the PostgreSQL of the installation.
ALTER TABLE jobs.job_runs DROP CONSTRAINT job_runs_check1;
ALTER TABLE jobs.job_runs ADD CONSTRAINT job_runs_terminal_time CHECK ((state IN ('running','queued'))=(finished_at IS NULL));
CREATE FUNCTION jobs.preserve_run_settings() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE e record; d record;
BEGIN
 IF (NEW.run_as,NEW.run_as_kind,NEW.purpose,NEW.run_as_author,NEW.notification_author)
   IS DISTINCT FROM (OLD.run_as,OLD.run_as_kind,OLD.purpose,OLD.run_as_author,OLD.notification_author) THEN
   RAISE EXCEPTION 'executor da ocorrência é imutável';
 END IF;
 FOR e IN SELECT key,value FROM jsonb_each(OLD.events) LOOP
   IF NOT (NEW.events ? e.key) OR ((NEW.events->e.key) - 'deliveries') IS DISTINCT FROM (e.value - 'deliveries') THEN
     RAISE EXCEPTION 'evento da ocorrência é imutável';
   END IF;
   FOR d IN SELECT key,value FROM jsonb_each(e.value->'deliveries') LOOP
     IF NEW.events->e.key->'deliveries'->d.key IS DISTINCT FROM d.value THEN
       RAISE EXCEPTION 'recibo de entrega é imutável';
     END IF;
   END LOOP;
 END LOOP;
 RETURN NEW;
END $$;
CREATE TRIGGER preserve_run_settings BEFORE UPDATE ON jobs.job_runs FOR EACH ROW EXECUTE FUNCTION jobs.preserve_run_settings();
GRANT UPDATE (run_as_author,notification_author) ON jobs.jobs TO datacube_app;
GRANT SELECT (notification_pending) ON jobs.job_runs TO datacube_system;
GRANT UPDATE (started_at,events,stop_reason,notification_pending) ON jobs.job_runs TO datacube_app;
RESET ROLE;
