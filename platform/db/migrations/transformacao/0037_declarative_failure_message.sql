-- Reason for a pipeline ETL (release port) failure: the phrase that the screen shows next to the code.
-- Server text only (SQL, table and column names, limits); never line value.
SET LOCAL ROLE transformacao_owner;
ALTER TABLE transformacao.declarative_updates ADD COLUMN failure_message text CHECK (failure_message IS NULL OR char_length(failure_message) BETWEEN 1 AND 500);
-- FORCE RLS and grants come from the table.
RESET ROLE;
