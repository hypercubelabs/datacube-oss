-- DAT-276 (DSH-18): IANA from the dashboard schedule (Databricks Time Zone). Cron is read on the wall clock of that
-- spindle; the existing calendars are still in UTC (default value), without changing the next time of any.
SET LOCAL ROLE aplicacoes_dashboards_owner;
ALTER TABLE aplicacoes_dashboards.dashboard_schedules ADD COLUMN timezone text NOT NULL DEFAULT 'UTC' CHECK (length(timezone) BETWEEN 1 AND 64);
GRANT UPDATE (timezone) ON aplicacoes_dashboards.dashboard_schedules TO datacube_app;
RESET ROLE;
