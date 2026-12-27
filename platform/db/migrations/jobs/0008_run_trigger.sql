SET LOCAL ROLE jobs_owner;
ALTER TABLE jobs.job_runs DROP CONSTRAINT job_runs_trigger_check;
ALTER TABLE jobs.job_runs ADD CONSTRAINT job_runs_trigger_check CHECK(trigger IN ('manual','cron','api'));
RESET ROLE;
