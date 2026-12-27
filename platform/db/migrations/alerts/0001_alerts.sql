-- DAT-64. Automation(kind=alert) in Canon Stock Storage; history without output lines.
SET LOCAL ROLE acoes_owner;
CREATE TABLE acoes.automations (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  automation_id fundacao.identifier NOT NULL,
  kind text NOT NULL CHECK (kind = 'alert'),
  owner_subject_id fundacao.identifier NOT NULL,
  owner_kind text NOT NULL CHECK (owner_kind IN ('human', 'service')),
  owner_purpose text NOT NULL,
  spec jsonb NOT NULL CHECK (jsonb_typeof(spec) = 'object'),
  state text NOT NULL CHECK (state IN ('enabled', 'paused')),
  status text CHECK (status IN ('ok', 'triggered', 'error')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  next_at timestamptz NOT NULL,
  previous_digest text CHECK (previous_digest ~ '^sha256:[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, workspace_id, automation_id)
);
CREATE INDEX automations_due ON acoes.automations (tenant_id, next_at) WHERE state = 'enabled';
CREATE TABLE acoes.alert_history (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  automation_id fundacao.identifier NOT NULL,
  evaluation_id fundacao.identifier NOT NULL,
  scheduled_at timestamptz NOT NULL,
  started_at timestamptz NOT NULL,
  finished_at timestamptz,
  run_id fundacao.identifier,
  status text NOT NULL CHECK (status IN ('pending', 'ok', 'triggered', 'error')),
  error_code text CHECK (error_code IN ('access_denied', 'query_failed', 'invalid_result', 'dependency_unavailable', 'evaluation_expired')),
  notification_at timestamptz,
  PRIMARY KEY (tenant_id, workspace_id, evaluation_id),
  UNIQUE (tenant_id, workspace_id, automation_id, scheduled_at),
  FOREIGN KEY (tenant_id, workspace_id, automation_id) REFERENCES acoes.automations (tenant_id, workspace_id, automation_id),
  CHECK ((status = 'pending') = (finished_at IS NULL)),
  CHECK ((status = 'triggered') = (notification_at IS NOT NULL)),
  CHECK ((status = 'error') = (error_code IS NOT NULL)),
  CHECK (status <> 'pending' OR run_id IS NOT NULL)
);
CREATE UNIQUE INDEX alert_one_pending ON acoes.alert_history (tenant_id, workspace_id, automation_id) WHERE status = 'pending';
ALTER TABLE acoes.automations ENABLE ROW LEVEL SECURITY;
ALTER TABLE acoes.automations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON acoes.automations
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
ALTER TABLE acoes.alert_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE acoes.alert_history FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON acoes.alert_history
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT ON acoes.automations, acoes.alert_history TO datacube_app;
GRANT UPDATE (state, status, revision, next_at, previous_digest) ON acoes.automations TO datacube_app;
GRANT UPDATE (status, finished_at, error_code, notification_at) ON acoes.alert_history TO datacube_app;
RESET ROLE;
