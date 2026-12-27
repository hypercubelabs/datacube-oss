-- Suggest ontology with Tess: the request for suggestion (who asked, tables, executions in progress, measurements and the final report).
-- Additive: a new table, no changes to existing ones. The result of truth is the ontology branch that the request records (owner: branches).
-- The request is from one person only: RLS per tenant E per subject (app.subject) in every operation. No one reads or changes someone else's request.
-- `profiles` guard only counts and column names; value samples are never recorded.
SET LOCAL ROLE ontologia_owner;

CREATE TABLE ontologia.ontology_suggestions (
  tenant_id        fundacao.identifier NOT NULL,
  workspace_id     fundacao.identifier NOT NULL,
  suggestion_id    fundacao.identifier NOT NULL,
  owner_subject_id fundacao.identifier NOT NULL,
  state            text NOT NULL CHECK (state IN ('running', 'ready', 'failed', 'canceled')),
  phase            text NOT NULL CHECK (phase IN ('measure', 'link', 'write', 'done')),
  request          jsonb NOT NULL CHECK (jsonb_typeof(request) = 'object'),
  -- Current phase executions: [{runId, purpose, table? , probes? }].
  runs             jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(runs) = 'array'),
  profiles         jsonb CHECK (profiles IS NULL OR jsonb_typeof(profiles) = 'array'),
  plan             jsonb CHECK (plan IS NULL OR jsonb_typeof(plan) = 'object'),
  result           jsonb CHECK (result IS NULL OR jsonb_typeof(result) = 'object'),
  branch_id        fundacao.identifier,
  error_code       text CHECK (error_code IS NULL OR length(error_code) BETWEEN 1 AND 64),
  error_message    text CHECK (error_message IS NULL OR length(error_message) BETWEEN 1 AND 500),
  revision         integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, suggestion_id)
);
CREATE INDEX ontology_suggestions_by_owner ON ontologia.ontology_suggestions (tenant_id, workspace_id, owner_subject_id, created_at DESC);

ALTER TABLE ontologia.ontology_suggestions ENABLE ROW LEVEL SECURITY;
ALTER TABLE ontologia.ontology_suggestions FORCE ROW LEVEL SECURITY;
CREATE POLICY suggestion_owner ON ontologia.ontology_suggestions
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '') AND owner_subject_id = nullif(current_setting('app.subject', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '') AND owner_subject_id = nullif(current_setting('app.subject', true), ''));

GRANT SELECT, INSERT ON ontologia.ontology_suggestions TO datacube_app;
GRANT UPDATE (state, phase, runs, profiles, plan, result, branch_id, error_code, error_message, revision, updated_at) ON ontologia.ontology_suggestions TO datacube_app;
RESET ROLE;
