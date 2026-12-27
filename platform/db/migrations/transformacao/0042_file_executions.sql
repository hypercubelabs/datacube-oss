-- DAT-248 (SQL-07, JOB-01): Run of a workspace file (.py or .sql) and Python job script task.
-- One line per run: the file and revision that they ran, who rotated (primary frozen on admission), parameters (sys.argv), plan
-- (definition, digests, run and revalidated sources) and Python outputs by try, which are only worth with the commit receipt.
-- New table: no existing data changes.
SET LOCAL ROLE transformacao_owner;
CREATE TABLE transformacao.file_executions (
  tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
  execution_id fundacao.identifier NOT NULL, file_id fundacao.identifier NOT NULL,
  file_revision integer NOT NULL CHECK (file_revision > 0),
  subject_id fundacao.identifier NOT NULL,
  principal jsonb NOT NULL CHECK (jsonb_typeof(principal) = 'object'),
  language text NOT NULL CHECK (language IN ('python', 'sql')),
  parameters jsonb NOT NULL CHECK (jsonb_typeof(parameters) = 'array'),
  plan jsonb NOT NULL CHECK (jsonb_typeof(plan) = 'object'),
  outputs jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(outputs) = 'object' AND octet_length(outputs::text) <= 1048576),
  stop_requested boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, workspace_id, execution_id)
);
CREATE INDEX file_executions_run ON transformacao.file_executions (tenant_id, workspace_id, (plan->>'runId'));
ALTER TABLE transformacao.file_executions ENABLE ROW LEVEL SECURITY;
ALTER TABLE transformacao.file_executions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON transformacao.file_executions
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT ON transformacao.file_executions TO datacube_app;
-- The plan is immutable after admission; only the exits by attempt and the request for a stop change.
GRANT UPDATE (outputs, stop_requested) ON transformacao.file_executions TO datacube_app;
RESET ROLE;
