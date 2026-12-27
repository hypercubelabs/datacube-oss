-- Apps "MLflow experiment" feature (CMP-06): guard the id of the linked experiment (can_read or can_edit).
-- Same canonical table; FORCE RLS, owner and record in concepts.yaml of 0014.
SET LOCAL ROLE aplicacoes_owner;
ALTER TABLE aplicacoes.hosted_app_resources
 DROP CONSTRAINT hosted_app_resources_target_check,
 ADD COLUMN experiment_id fundacao.identifier,
 ADD CONSTRAINT hosted_app_resources_target_check CHECK (
   (kind='sql_warehouse' AND pool_id IS NOT NULL AND permission IN('use','manage')
    AND dataset_id IS NULL AND catalog_name IS NULL AND schema_name IS NULL AND table_name IS NULL
    AND secret_scope_id IS NULL AND secret_key_id IS NULL AND volume_id IS NULL AND volume_name IS NULL AND semantic_index_id IS NULL AND job_id IS NULL AND lakebase_project_id IS NULL AND experiment_id IS NULL)
   OR (kind='uc_table' AND pool_id IS NULL AND permission IN('select','modify') AND dataset_id IS NOT NULL
    AND catalog_name IS NOT NULL AND schema_name IS NOT NULL AND table_name IS NOT NULL
    AND secret_scope_id IS NULL AND secret_key_id IS NULL AND volume_id IS NULL AND volume_name IS NULL AND semantic_index_id IS NULL AND job_id IS NULL AND lakebase_project_id IS NULL AND experiment_id IS NULL)
   OR (kind='secret' AND permission='read' AND secret_scope_id IS NOT NULL AND secret_key_id IS NOT NULL
    AND pool_id IS NULL AND dataset_id IS NULL AND catalog_name IS NULL AND schema_name IS NULL AND table_name IS NULL
    AND volume_id IS NULL AND volume_name IS NULL AND semantic_index_id IS NULL AND job_id IS NULL AND lakebase_project_id IS NULL AND experiment_id IS NULL)
   OR (kind='uc_volume' AND permission IN('read','read_write') AND volume_id IS NOT NULL AND volume_name IS NOT NULL
    AND catalog_name IS NOT NULL AND schema_name IS NOT NULL AND table_name IS NULL
    AND pool_id IS NULL AND dataset_id IS NULL AND secret_scope_id IS NULL AND secret_key_id IS NULL AND semantic_index_id IS NULL AND job_id IS NULL AND lakebase_project_id IS NULL AND experiment_id IS NULL)
   OR (kind='vector_search_index' AND permission='query' AND semantic_index_id IS NOT NULL
    AND pool_id IS NULL AND dataset_id IS NULL AND catalog_name IS NULL AND schema_name IS NULL AND table_name IS NULL
    AND secret_scope_id IS NULL AND secret_key_id IS NULL AND volume_id IS NULL AND volume_name IS NULL AND job_id IS NULL AND lakebase_project_id IS NULL AND experiment_id IS NULL)
   OR (kind='job' AND permission IN('view','run') AND job_id IS NOT NULL
    AND pool_id IS NULL AND dataset_id IS NULL AND catalog_name IS NULL AND schema_name IS NULL AND table_name IS NULL
    AND secret_scope_id IS NULL AND secret_key_id IS NULL AND volume_id IS NULL AND volume_name IS NULL AND semantic_index_id IS NULL AND lakebase_project_id IS NULL AND experiment_id IS NULL)
   OR (kind='database' AND permission='can_connect_and_create' AND lakebase_project_id IS NOT NULL
    AND pool_id IS NULL AND dataset_id IS NULL AND catalog_name IS NULL AND schema_name IS NULL AND table_name IS NULL
    AND secret_scope_id IS NULL AND secret_key_id IS NULL AND volume_id IS NULL AND volume_name IS NULL AND semantic_index_id IS NULL AND job_id IS NULL AND experiment_id IS NULL)
   OR (kind='experiment' AND permission IN('can_read','can_edit') AND experiment_id IS NOT NULL
    AND pool_id IS NULL AND dataset_id IS NULL AND catalog_name IS NULL AND schema_name IS NULL AND table_name IS NULL
    AND secret_scope_id IS NULL AND secret_key_id IS NULL AND volume_id IS NULL AND volume_name IS NULL AND semantic_index_id IS NULL AND job_id IS NULL AND lakebase_project_id IS NULL)
 );
RESET ROLE;
