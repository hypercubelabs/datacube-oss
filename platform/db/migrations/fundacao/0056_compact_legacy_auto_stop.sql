-- DAT-101: Pre-typed installations registered installation-cli without membership.
-- It only recognizes the two IDs and the original integral profile. It does not manufacture type of authorship.
UPDATE fundacao.compute_pools SET auto_stop_minutes=1,revision=revision+1
 WHERE pool_id IN ('compact-python','compact-duckdb') AND created_by='installation-cli'
   AND created_by_kind IS NULL AND auto_stop_minutes=0 AND max_concurrent_runs=1
   AND max_queued_runs=10 AND budget='{"cpuMillis":60000,"memoryBytes":268435456,"timeoutSeconds":120,"inputBytes":1048576,"outputBytes":1048576,"egressHosts":[],"maxCalls":0}'::jsonb;
