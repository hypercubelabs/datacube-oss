-- operacao/0002: Monthly budgets of Account Console › Usage › Budgets (concept budget).
-- Like Databricks, a budget only AVISA: has a name and up to four monthly dollar limits, each with the e-mails that receive the
-- warning when the month's spending passes it. It doesn't block anything.
-- The expense is NOT here: it is calculated in reading from the cost that the provider reported in tess.invocations (the only dollar
-- cost that the Datacube measures). Here only the definition and what limits have already been warned in the month, not to repeat.
-- This migration runs like the migrating role (superuser), such as operacao/0001.

SET LOCAL ROLE operacao_owner;

CREATE TABLE operacao.budgets (
  tenant_id     fundacao.identifier NOT NULL,
  workspace_id  fundacao.identifier NOT NULL,
  budget_id     fundacao.identifier NOT NULL,
  name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  -- [{"amountUsd":"100.00","emails":["a@b.c"]}], from 1 to 4, different values (the API gives format).
  thresholds    jsonb NOT NULL CHECK (jsonb_typeof(thresholds) = 'array' AND jsonb_array_length(thresholds) BETWEEN 1 AND 4),
  -- Limits that have already been notified this month: {"month":"2026-11","mounts":["100.00"]}. Zera alone when the month changes.
  alerted       jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(alerted) = 'object'),
  created_by    fundacao.identifier NOT NULL,
  created_kind  text NOT NULL CHECK (created_kind IN ('human', 'service')),
  created_purpose text NOT NULL,
  revision      integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, budget_id)
);

ALTER TABLE operacao.budgets ENABLE ROW LEVEL SECURITY;
ALTER TABLE operacao.budgets FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON operacao.budgets
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

GRANT SELECT, INSERT, UPDATE, DELETE ON operacao.budgets TO datacube_app;

RESET ROLE;
