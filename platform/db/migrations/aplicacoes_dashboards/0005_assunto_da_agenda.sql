-- R4A (DAT-276, DSH-18): Custom email subject from the dashboard agenda, the subject of e-mail sent to subscribers after each update.
-- Agendas that already exist are left without their own subject and follow the default subject (name and state of the dashboard).
-- The agenda Edit and Subscribe/Unsubscribe from whom you only read change subscribers and subject without deleting and creating the agenda again.
SET LOCAL ROLE aplicacoes_dashboards_owner;
ALTER TABLE aplicacoes_dashboards.dashboard_schedules ADD COLUMN subject text
  CHECK (subject IS NULL OR (char_length(subject) BETWEEN 1 AND 200 AND btrim(subject) <> '' AND subject !~ '[[:cntrl:]]'));
GRANT UPDATE (subscribers, subject) ON aplicacoes_dashboards.dashboard_schedules TO datacube_app;
RESET ROLE;
