-- dados/0031c: query result without table (SELECT 1) has empty source_access (DAT-102b); the saved snapshot is synthetic.
SET LOCAL ROLE dados_owner;
ALTER TABLE dados.results DROP CONSTRAINT results_source_access_shape;
ALTER TABLE dados.results ADD CONSTRAINT results_source_access_shape CHECK (source_access IS NULL OR (jsonb_typeof(source_access) = 'array' AND jsonb_array_length(source_access) BETWEEN 0 AND 1000));
RESET ROLE;
