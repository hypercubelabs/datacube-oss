-- DAT-278 (JOB-04/05/06): interval triggers, continuous and file arrival.
-- The definition continues in jobs.definition; here only the milestone of the last file seen and the new types of occurrence.
SET LOCAL ROLE jobs_owner;
ALTER TABLE jobs.job_runs DROP CONSTRAINT job_runs_trigger_check;
ALTER TABLE jobs.job_runs ADD CONSTRAINT job_runs_trigger_check CHECK (trigger IN ('manual','cron','api','periodic','continuous','file_arrival'));
-- Every occurrence created by the scheduler saves the instant to which it belongs; manual and API do not.
ALTER TABLE jobs.job_runs DROP CONSTRAINT job_runs_check;
ALTER TABLE jobs.job_runs ADD CONSTRAINT job_runs_scheduled_for CHECK ((trigger IN ('cron','periodic','continuous','file_arrival')) = (scheduled_for IS NOT NULL));
-- File arrival: Only files changed after this instant trigger an execution.
ALTER TABLE jobs.jobs ADD COLUMN trigger_watermark timestamptz;
GRANT UPDATE (trigger_watermark) ON jobs.jobs TO datacube_app;
RESET ROLE;
