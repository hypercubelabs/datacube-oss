-- DAT-101 K-C/K-D: minimum life cycle schedule under FORCE RLS already existing.
-- capacidade/estado metadata only; never budget, spec, names or query data.
SET LOCAL ROLE fundacao_owner;
CREATE POLICY system_compute_lifecycle ON fundacao.compute_pools FOR SELECT TO datacube_system
  USING (deleted_at IS NULL AND (state='starting' OR (state='ready' AND auto_stop_minutes>0)));
GRANT SELECT(tenant_id,state,auto_stop_minutes,deleted_at) ON fundacao.compute_pools TO datacube_system;
CREATE FUNCTION fundacao.compute_lifecycle_tenants() RETURNS TABLE(tenant_id text)
  LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,fundacao AS $$
    SELECT DISTINCT p.tenant_id::text FROM fundacao.compute_pools p
    WHERE p.deleted_at IS NULL AND (p.state='starting' OR (p.state='ready' AND p.auto_stop_minutes>0))
  $$;
REVOKE ALL ON FUNCTION fundacao.compute_lifecycle_tenants() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fundacao.compute_lifecycle_tenants() TO datacube_system;
RESET ROLE;
-- Compact pools perform ephemeral processes; the register should also sleep.
-- Only the original profile is updated; custom settings are preserved.
UPDATE fundacao.compute_pools SET auto_stop_minutes=1,revision=revision+1
 WHERE pool_id IN ('compact-python','compact-duckdb') AND created_by='installation-cli'
   AND created_by_kind='service' AND auto_stop_minutes=0 AND max_concurrent_runs=1
   AND max_queued_runs=10 AND budget='{"cpuMillis":60000,"memoryBytes":268435456,"timeoutSeconds":120,"inputBytes":1048576,"outputBytes":1048576,"egressHosts":[],"maxCalls":0}'::jsonb;
