-- DAT-73: an occurrence executes the accepted definition in its creation; removal is tombstone.
SET LOCAL ROLE jobs_owner;
ALTER TABLE jobs.jobs ADD COLUMN tombstoned_at timestamptz;
ALTER TABLE jobs.job_runs ADD COLUMN definition jsonb CHECK (jsonb_typeof(definition) = 'object');
RESET ROLE;
-- The migration runners apply the legacy of all tenants; jobs_owner is subject to FORCE RLS.
UPDATE jobs.job_runs r SET definition = j.definition FROM jobs.jobs j
  WHERE j.tenant_id=r.tenant_id AND j.workspace_id=r.workspace_id AND j.job_id=r.job_id;
SET LOCAL ROLE jobs_owner;
ALTER TABLE jobs.job_runs ALTER COLUMN definition SET NOT NULL;
ALTER TABLE jobs.job_runs ADD COLUMN cancel_requested_at timestamptz;
ALTER TABLE jobs.job_runs DROP CONSTRAINT job_runs_state_check;
ALTER TABLE jobs.job_runs ADD CONSTRAINT job_runs_state_check CHECK (state IN ('running','succeeded','failed','canceled'));
GRANT UPDATE (definition, tombstoned_at) ON jobs.jobs TO datacube_app;
GRANT UPDATE (cancel_requested_at) ON jobs.job_runs TO datacube_app;
RESET ROLE;
