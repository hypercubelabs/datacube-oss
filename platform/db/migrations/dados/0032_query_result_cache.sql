-- DAT-92: provenance of cloned result. Lines remain exclusively belonging to dados.results.
SET LOCAL ROLE dados_owner;

ALTER TABLE dados.results
  ADD COLUMN from_result_cache boolean NOT NULL DEFAULT false,
  ADD COLUMN cache_origin_statement_id fundacao.identifier;
ALTER TABLE dados.results ADD CONSTRAINT results_cache_origin CHECK (
  (from_result_cache = false AND cache_origin_statement_id IS NULL)
  OR (from_result_cache = true AND cache_origin_statement_id IS NOT NULL)
);

RESET ROLE;
