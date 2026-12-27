-- DAT-278 (JOB-17/18/21): ETL validation only pipeline update (Dry run) or only from the chosen
-- tables (Run file, Run pipeline with table selection). Old updates remain complete and saved.
SET LOCAL ROLE transformacao_owner;
ALTER TABLE transformacao.declarative_updates ADD COLUMN validate_only boolean NOT NULL DEFAULT false;
ALTER TABLE transformacao.declarative_updates ADD COLUMN refresh_selection jsonb
  CHECK (refresh_selection IS NULL OR (jsonb_typeof(refresh_selection) = 'array' AND jsonb_array_length(refresh_selection) BETWEEN 1 AND 50));
-- Validation does not record table: it does not live with selection or full refresh.
ALTER TABLE transformacao.declarative_updates ADD CONSTRAINT declarative_validate_only CHECK (NOT validate_only OR (refresh_selection IS NULL AND NOT full_refresh));
-- FORCE RLS and grants come from the table.
RESET ROLE;
