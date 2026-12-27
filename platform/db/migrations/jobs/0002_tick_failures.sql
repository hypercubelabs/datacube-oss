-- DAT-62: consecutive failures survive restarts and limit automatic retractions.
SET LOCAL ROLE jobs_owner;
ALTER TABLE jobs.jobs ADD COLUMN tick_failures integer NOT NULL DEFAULT 0 CHECK (tick_failures >= 0);
ALTER TABLE jobs.jobs ADD COLUMN pause_reason text;
GRANT UPDATE (tick_failures, pause_reason) ON jobs.jobs TO datacube_app;
GRANT SELECT (tick_failures) ON jobs.jobs TO datacube_system;
RESET ROLE;
