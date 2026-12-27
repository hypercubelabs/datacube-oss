-- transformacao/0026b: SQL query without table (SELECT 1, SHOW ...) can be saved and executed, as in Databricks (DAT-102b).
-- The list of declared datasets is now accepted 0 items; the temporary result (dados.results) no longer requires a source dataset: without input,
-- the saved snapshot is synthetic (the result itself) and source_access is empty.
SET LOCAL ROLE transformacao_owner;
ALTER TABLE transformacao.queries DROP CONSTRAINT queries_datasets_check;
ALTER TABLE transformacao.queries ADD CONSTRAINT queries_datasets_check CHECK (jsonb_typeof(datasets) = 'array' AND jsonb_array_length(datasets) BETWEEN 0 AND 1000);
RESET ROLE;
