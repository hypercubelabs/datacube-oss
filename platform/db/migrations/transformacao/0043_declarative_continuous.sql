-- DAT-248 (JOB-22): Continuous mode of the ETL pipeline. Continuous update does not end: every time an entry following the table
-- (followLatest) wins new version, the coordinator here saves the version that goes to read (key "arquivo/alias") and recomputs the file
-- and those who depend on it. The frozen definition of the update remains immutable (preserve_declarative_execution_context trigger);
-- existing updates get the object empty and read only the definition, as before.
SET LOCAL ROLE transformacao_owner;
ALTER TABLE transformacao.declarative_updates ADD COLUMN input_snapshots jsonb NOT NULL DEFAULT '{}'::jsonb
  CHECK (jsonb_typeof(input_snapshots) = 'object');
-- FORCE RLS and grants come from the table.
RESET ROLE;
