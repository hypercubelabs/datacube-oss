-- The ID and canonical address fix the logical generation of the bound volume.
SET LOCAL ROLE aplicacoes_owner;
ALTER TABLE aplicacoes.hosted_app_resources
 DROP CONSTRAINT hosted_app_resources_target_check,
 ADD COLUMN volume_id fundacao.identifier,
 ADD COLUMN volume_name fundacao.identifier,
 ADD CONSTRAINT hosted_app_resources_target_check CHECK (
   (kind='sql_warehouse' AND pool_id IS NOT NULL AND permission IN('use','manage')
    AND dataset_id IS NULL AND catalog_name IS NULL AND schema_name IS NULL AND table_name IS NULL
    AND secret_scope_id IS NULL AND secret_key_id IS NULL AND volume_id IS NULL AND volume_name IS NULL)
   OR (kind='uc_table' AND pool_id IS NULL AND permission='select' AND dataset_id IS NOT NULL
    AND catalog_name IS NOT NULL AND schema_name IS NOT NULL AND table_name IS NOT NULL
    AND secret_scope_id IS NULL AND secret_key_id IS NULL AND volume_id IS NULL AND volume_name IS NULL)
   OR (kind='secret' AND permission='read' AND secret_scope_id IS NOT NULL AND secret_key_id IS NOT NULL
    AND pool_id IS NULL AND dataset_id IS NULL AND catalog_name IS NULL AND schema_name IS NULL AND table_name IS NULL
    AND volume_id IS NULL AND volume_name IS NULL)
   OR (kind='uc_volume' AND permission='read' AND volume_id IS NOT NULL AND volume_name IS NOT NULL
    AND catalog_name IS NOT NULL AND schema_name IS NOT NULL AND table_name IS NULL
    AND pool_id IS NULL AND dataset_id IS NULL AND secret_scope_id IS NULL AND secret_key_id IS NULL)
 );
RESET ROLE;
