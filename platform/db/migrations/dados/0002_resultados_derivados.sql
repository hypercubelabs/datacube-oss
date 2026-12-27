-- dados/0002: result derived from several inputs (DAT-39, A12 minimum).
-- The result of an SQL query is born from one or more input snapshots, each dealing with the Main policy that asked for the run. It is not a
-- dataset column (the column policy does not apply the calculated column), so keep the ACESSO that was worth in each entry at the commit moment
-- (allowed columns and line filter). Reading requires the subject to be the same as the one who requested the run and that each entry continue allowing at
-- least the same access: policy revoked or narrowed after = 403 policy_revoked (turn again). `dataset_id` and `snapshot` are still pointing to the first entry.
SET LOCAL ROLE dados_owner;

ALTER TABLE dados.results ADD COLUMN source_access jsonb
  CONSTRAINT results_source_access_shape CHECK (source_access IS NULL OR (jsonb_typeof(source_access) = 'array' AND jsonb_array_length(source_access) BETWEEN 1 AND 1000));

RESET ROLE;
