-- DAT-62: agenda and coordination belong to Jobs. Execution remains in the APIs of the owners.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'jobs_owner') THEN
    CREATE ROLE jobs_owner NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
END $$;
ALTER ROLE jobs_owner NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
CREATE SCHEMA jobs AUTHORIZATION jobs_owner;
GRANT USAGE ON SCHEMA fundacao TO jobs_owner;
SET LOCAL ROLE jobs_owner;
REVOKE ALL ON SCHEMA jobs FROM PUBLIC;
GRANT USAGE ON SCHEMA jobs TO datacube_app, datacube_system;

CREATE TABLE jobs.jobs (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  job_id fundacao.identifier NOT NULL,
  owner_subject_id fundacao.identifier NOT NULL,
  owner_kind text NOT NULL CHECK (owner_kind IN ('human','service')),
  purpose text NOT NULL,
  definition jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object'),
  schedule_state text NOT NULL CHECK (schedule_state IN ('active','paused','none')),
  next_run_at timestamptz,
  retry_after timestamptz,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, workspace_id, job_id),
  CHECK ((schedule_state = 'active') = (next_run_at IS NOT NULL))
);
CREATE INDEX jobs_due ON jobs.jobs (next_run_at, tenant_id) WHERE schedule_state = 'active';

CREATE TABLE jobs.job_runs (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  job_id fundacao.identifier NOT NULL,
  run_id fundacao.identifier NOT NULL,
  owner_subject_id fundacao.identifier NOT NULL,
  occurrence text NOT NULL CHECK (length(occurrence) BETWEEN 1 AND 160),
  expected_revision integer NOT NULL CHECK (expected_revision > 0),
  trigger text NOT NULL CHECK (trigger IN ('manual','cron')),
  scheduled_for timestamptz,
  state text NOT NULL DEFAULT 'running' CHECK (state IN ('running','succeeded','failed')),
  tasks jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(tasks) = 'array'),
  failure_code text,
  created_at timestamptz NOT NULL,
  finished_at timestamptz,
  PRIMARY KEY (tenant_id, workspace_id, run_id),
  FOREIGN KEY (tenant_id, workspace_id, job_id) REFERENCES jobs.jobs (tenant_id, workspace_id, job_id),
  UNIQUE (tenant_id, workspace_id, job_id, occurrence),
  CHECK ((trigger = 'cron') = (scheduled_for IS NOT NULL)),
  CHECK ((state = 'running') = (finished_at IS NULL)),
  CHECK (failure_code IS NULL OR state = 'failed')
);
CREATE INDEX job_runs_pending ON jobs.job_runs (tenant_id, workspace_id, job_id, created_at, run_id) WHERE state = 'running';
CREATE INDEX job_runs_history ON jobs.job_runs (tenant_id, workspace_id, job_id, created_at DESC, run_id DESC);
CREATE UNIQUE INDEX job_runs_manual_idempotency ON jobs.job_runs (tenant_id, owner_subject_id, occurrence) WHERE trigger = 'manual';

ALTER TABLE jobs.jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE jobs.jobs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON jobs.jobs TO datacube_app, jobs_owner
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
ALTER TABLE jobs.job_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE jobs.job_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON jobs.job_runs TO datacube_app, jobs_owner
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT ON jobs.jobs, jobs.job_runs TO datacube_app;
GRANT UPDATE (schedule_state, next_run_at, retry_after, revision) ON jobs.jobs TO datacube_app;
GRANT UPDATE (state, tasks, failure_code, finished_at) ON jobs.job_runs TO datacube_app;

-- Only discovered: system reads agenda/estado, never definition, identity, parameters or receipts.
CREATE POLICY system_scan ON jobs.jobs FOR SELECT TO datacube_system USING (true);
CREATE POLICY system_scan ON jobs.job_runs FOR SELECT TO datacube_system USING (true);
GRANT SELECT (tenant_id, schedule_state, next_run_at, retry_after) ON jobs.jobs TO datacube_system;
GRANT SELECT (tenant_id, state) ON jobs.job_runs TO datacube_system;
RESET ROLE;
