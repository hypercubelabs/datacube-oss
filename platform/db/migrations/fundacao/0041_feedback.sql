-- DAT-100. Product feedback; text does not enter the audit or search index.
SET LOCAL ROLE fundacao_owner;
CREATE TABLE fundacao.feedback (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  subject_id fundacao.identifier NOT NULL,
  feedback_id fundacao.identifier NOT NULL,
  page text NOT NULL CHECK (length(page) BETWEEN 1 AND 1024),
  text text NOT NULL CHECK (length(btrim(text)) BETWEEN 1 AND 10000),
  rating integer CHECK (rating BETWEEN 1 AND 5),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, feedback_id)
);
CREATE INDEX feedback_by_time ON fundacao.feedback (tenant_id, workspace_id, created_at DESC, feedback_id DESC);
ALTER TABLE fundacao.feedback ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.feedback FORCE ROW LEVEL SECURITY;
CREATE POLICY feedback_insert ON fundacao.feedback FOR INSERT WITH CHECK (
  tenant_id = nullif(current_setting('app.tenant_id', true), '') AND
  workspace_id = nullif(current_setting('app.feedback_workspace', true), '') AND
  subject_id = nullif(current_setting('app.subject', true), '')
);
CREATE POLICY feedback_admin_read ON fundacao.feedback FOR SELECT USING (
  tenant_id = nullif(current_setting('app.tenant_id', true), '') AND
  workspace_id = nullif(current_setting('app.feedback_workspace', true), '') AND
  current_setting('app.feedback_admin', true) = 'true'
);
GRANT SELECT, INSERT ON fundacao.feedback TO datacube_app;
RESET ROLE;
