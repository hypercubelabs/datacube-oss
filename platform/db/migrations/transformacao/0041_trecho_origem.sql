-- DAT-275 (R2A, SQL-04): the SQL Editor (Run selected, Run all states) saves from which query, and from which version, it exits.
-- Thus the Query History shows the execution of the snippet with the name and link of the query, as Databricks shows all editor execution.
-- Only the internal query of the stretch (sample-editor-) originates; the line remains immutable (only INSERT and SELECT).
SET LOCAL ROLE transformacao_owner;
ALTER TABLE transformacao.queries
  ADD COLUMN origin_query_id fundacao.identifier,
  ADD COLUMN origin_version_no integer CHECK (origin_version_no > 0),
  ADD CONSTRAINT queries_origin_editor_statement CHECK ((origin_query_id IS NULL) = (origin_version_no IS NULL) AND (origin_query_id IS NULL OR query_id LIKE 'sample-editor-%'));
-- FORCE RLS and append-only grants inherited from the table.
RESET ROLE;
