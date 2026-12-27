-- DAT-178 T6: Agent benchmarks (Monitor and Benchmark of the agent's room). Cases are only born by action of one person (Add to benchmarks from a note, or Add benchmark by hand);
-- Nothing becomes a case alone. Each execution is an evaluation with the result of each case (good, bad, manual, error). The text of the question and the reference SQL are the case;
-- the generated SQL is only read by those who can read the agent sources now (reading checks the ACL).
SET LOCAL ROLE tess_owner;
CREATE TABLE tess.agent_benchmark_cases (
  tenant_id     fundacao.identifier NOT NULL,
  workspace_id  fundacao.identifier NOT NULL,
  agent_id      fundacao.identifier NOT NULL,
  case_id       fundacao.identifier NOT NULL,
  question      text NOT NULL CHECK (length(question) BETWEEN 1 AND 4000),
  reference_sql text CHECK (reference_sql IS NULL OR length(reference_sql) BETWEEN 1 AND 32000),
  source        jsonb NOT NULL CHECK (jsonb_typeof(source) = 'object' AND pg_column_size(source) < 2048),
  created_by    fundacao.identifier NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, agent_id, case_id)
);
-- A note turns into a case at most.
CREATE UNIQUE INDEX agent_benchmark_cases_message ON tess.agent_benchmark_cases (tenant_id, workspace_id, agent_id, (source ->> 'messageId')) WHERE source ->> 'messageId' IS NOT NULL;
CREATE TABLE tess.agent_benchmark_runs (
  tenant_id     fundacao.identifier NOT NULL,
  workspace_id  fundacao.identifier NOT NULL,
  agent_id      fundacao.identifier NOT NULL,
  run_id        fundacao.identifier NOT NULL,
  started_by    fundacao.identifier NOT NULL,
  state         text NOT NULL CHECK (state IN ('running', 'finished', 'interrupted')),
  results       jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(results) = 'array' AND jsonb_array_length(results) <= 20),
  created_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at   timestamptz,
  PRIMARY KEY (tenant_id, workspace_id, agent_id, run_id)
);
-- One execution at a time per agent: running costs model calls.
CREATE UNIQUE INDEX agent_benchmark_one_running ON tess.agent_benchmark_runs (tenant_id, workspace_id, agent_id) WHERE state = 'running';
CREATE INDEX agent_benchmark_runs_recent ON tess.agent_benchmark_runs (tenant_id, workspace_id, agent_id, created_at DESC);
ALTER TABLE tess.agent_benchmark_cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.agent_benchmark_cases FORCE ROW LEVEL SECURITY;
ALTER TABLE tess.agent_benchmark_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.agent_benchmark_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.agent_benchmark_cases USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
CREATE POLICY tenant_isolation ON tess.agent_benchmark_runs USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT ON tess.agent_benchmark_cases TO datacube_app;
GRANT SELECT, INSERT, UPDATE ON tess.agent_benchmark_runs TO datacube_app;
RESET ROLE;
