-- The link captures generation and namespace; it does not follow a replaced table.
SET LOCAL ROLE aplicacoes_owner;
ALTER TABLE aplicacoes.hosted_app_resources
  DROP CONSTRAINT hosted_app_resources_kind_check,
  DROP CONSTRAINT hosted_app_resources_permission_check,
  ALTER COLUMN pool_id DROP NOT NULL,
  ADD COLUMN dataset_id fundacao.identifier,
  ADD COLUMN catalog_name text,
  ADD COLUMN schema_name text,
  ADD COLUMN table_name text,
  ADD CONSTRAINT hosted_app_resources_target_check CHECK (
    (kind='sql_warehouse' AND pool_id IS NOT NULL AND permission IN ('use','manage')
      AND dataset_id IS NULL AND catalog_name IS NULL AND schema_name IS NULL AND table_name IS NULL)
    OR (kind='uc_table' AND pool_id IS NULL AND permission='select' AND dataset_id IS NOT NULL
      AND catalog_name IS NOT NULL AND schema_name IS NOT NULL AND table_name IS NOT NULL)
  );
RESET ROLE;
