-- DAT-120: Functions on ontology (names of the Palantir Foundry). Three tables of the Ontology group, each canonical_storage of a concept
-- (contracts/concepts.yaml): ontology-function (ontologia.functions), ontology-function-version (ontologia.function_versions) and ontology-function-execution
-- (ontologia.function_executions). FORCE ROW LEVEL SECURITY and policy by app.tenant_id at all.
--   - The published version is IMMUTABLE: the application only inserts (without UPDATE or DELETE). The executable body is in fundacao.artifacts (kind function), by
--     Runs artifacts record, with runtime fixed to fundacao.runtime_bindings.
--   - Execution (re draft test or call of published version) is receipt of who you called: the result enters by attempt (outputs), conferred on the commit.
SET LOCAL ROLE ontologia_owner;

CREATE TABLE ontologia.functions (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  function_id fundacao.identifier NOT NULL,
  api_name text NOT NULL CHECK (api_name ~ '^[a-z][A-Za-z0-9]{0,62}$'),
  display_name text NOT NULL CHECK (length(btrim(display_name)) BETWEEN 1 AND 256),
  description text CHECK (description IS NULL OR length(description) <= 2000),
  language text NOT NULL CHECK (language IN ('typescript', 'python')),
  owner_subject_id fundacao.identifier NOT NULL,
  latest_version text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, function_id),
  UNIQUE (tenant_id, workspace_id, api_name)
);

CREATE TABLE ontologia.function_versions (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  function_id fundacao.identifier NOT NULL,
  version text NOT NULL CHECK (version ~ '^(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})$'),
  artifact_version fundacao.identifier NOT NULL,
  document jsonb NOT NULL CHECK (jsonb_typeof(document) = 'object' AND document->>'version' = version),
  published_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, function_id, version),
  FOREIGN KEY (tenant_id, workspace_id, function_id) REFERENCES ontologia.functions (tenant_id, workspace_id, function_id)
);

CREATE TABLE ontologia.function_executions (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  execution_id fundacao.identifier NOT NULL,
  function_id fundacao.identifier NOT NULL,
  subject_id fundacao.identifier NOT NULL,
  mode text NOT NULL CHECK (mode IN ('test', 'call')),
  version text,
  artifact_version fundacao.identifier NOT NULL,
  run_id fundacao.identifier,
  spec_digest text,
  output_type jsonb NOT NULL,
  document jsonb NOT NULL CHECK (jsonb_typeof(document) = 'object'),
  outputs jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(outputs) = 'object'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, execution_id),
  CHECK ((mode = 'call') = (version IS NOT NULL)),
  FOREIGN KEY (tenant_id, workspace_id, function_id) REFERENCES ontologia.functions (tenant_id, workspace_id, function_id)
);
CREATE INDEX function_executions_run ON ontologia.function_executions (tenant_id, workspace_id, run_id);

ALTER TABLE ontologia.functions ENABLE ROW LEVEL SECURITY;
ALTER TABLE ontologia.functions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ontologia.functions
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
ALTER TABLE ontologia.function_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE ontologia.function_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ontologia.function_versions
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
ALTER TABLE ontologia.function_executions ENABLE ROW LEVEL SECURITY;
ALTER TABLE ontologia.function_executions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ontologia.function_executions
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

GRANT SELECT, INSERT ON ontologia.functions, ontologia.function_versions, ontologia.function_executions TO datacube_app;
-- Only the head of Function (last version and revision) and the execution progress change; the published version never.
GRANT UPDATE (latest_version, revision, updated_at) ON ontologia.functions TO datacube_app;
GRANT UPDATE (run_id, spec_digest, document, outputs) ON ontologia.function_executions TO datacube_app;

RESET ROLE;
