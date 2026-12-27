-- DAT-277: the alert becomes editable as in Databricks. Each edition records a version (Version editor history), the
-- last edition is in updated_at (filters "Modified this week" and "Last Modified"), Run as may be another identity
-- and the notification also records the return to OK and the destinations warned. Existing data are maintained.
SET LOCAL ROLE acoes_owner;
ALTER TABLE acoes.automations ADD COLUMN updated_at timestamptz;
ALTER TABLE acoes.automations ADD COLUMN run_as_subject_id fundacao.identifier;
ALTER TABLE acoes.automations ADD COLUMN run_as_kind text CHECK (run_as_kind IN ('human', 'service'));
ALTER TABLE acoes.automations ADD CONSTRAINT automations_run_as_check CHECK ((run_as_subject_id IS NULL) = (run_as_kind IS NULL));
CREATE TABLE acoes.alert_versions (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  automation_id fundacao.identifier NOT NULL,
  version_no integer NOT NULL CHECK (version_no > 0),
  spec jsonb NOT NULL CHECK (jsonb_typeof(spec) = 'object'),
  run_as_subject_id fundacao.identifier,
  saved_by fundacao.identifier NOT NULL,
  saved_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, workspace_id, automation_id, version_no),
  FOREIGN KEY (tenant_id, workspace_id, automation_id) REFERENCES acoes.automations (tenant_id, workspace_id, automation_id)
);
ALTER TABLE acoes.alert_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE acoes.alert_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON acoes.alert_versions
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
ALTER TABLE acoes.alert_history DROP CONSTRAINT alert_history_notification_check;
ALTER TABLE acoes.alert_history ADD CONSTRAINT alert_history_notification_check CHECK (notification_at IS NULL OR status IN ('triggered', 'ok'));
ALTER TABLE acoes.alert_history ADD COLUMN notification_event text CHECK (notification_event IN ('triggered', 'ok'));
ALTER TABLE acoes.alert_history ADD COLUMN notification_destinations jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(notification_destinations) = 'array');
ALTER TABLE acoes.alert_history ADD CONSTRAINT alert_history_notification_event_status_check CHECK ((notification_event IS NULL) OR (notification_at IS NOT NULL AND notification_event = status));
GRANT SELECT, INSERT ON acoes.alert_versions TO datacube_app;
GRANT UPDATE (spec, updated_at, run_as_subject_id, run_as_kind) ON acoes.automations TO datacube_app;
GRANT UPDATE (notification_event, notification_destinations) ON acoes.alert_history TO datacube_app;
RESET ROLE;
-- Migrating filling (outside RLS): the latest known edition is creation; the current definition becomes version 1;
-- Old notifications were all from Triggered.
UPDATE acoes.automations SET updated_at = created_at WHERE updated_at IS NULL;
INSERT INTO acoes.alert_versions (tenant_id, workspace_id, automation_id, version_no, spec, run_as_subject_id, saved_by, saved_at)
  SELECT tenant_id, workspace_id, automation_id, 1, spec, NULL, owner_subject_id, created_at FROM acoes.automations WHERE kind = 'alert'
  ON CONFLICT DO NOTHING;
UPDATE acoes.alert_history SET notification_event = 'triggered' WHERE notification_at IS NOT NULL AND notification_event IS NULL;
SET LOCAL ROLE acoes_owner;
ALTER TABLE acoes.automations ALTER COLUMN updated_at SET NOT NULL;
RESET ROLE;
