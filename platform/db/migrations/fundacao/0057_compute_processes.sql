-- DAT-101: physical inventory. Expired deadline never releases reservation: only confirmed removal.
SET LOCAL ROLE fundacao_owner;
ALTER TABLE fundacao.compute_pools ADD COLUMN runtime_required boolean NOT NULL DEFAULT false;
ALTER TABLE fundacao.compute_pools ADD COLUMN min_processes integer NOT NULL DEFAULT 1 CHECK(min_processes>=0 AND min_processes<=10000);
ALTER TABLE fundacao.compute_pools ADD CONSTRAINT compute_min_max CHECK(min_processes<=max_concurrent_runs);
GRANT SELECT(runtime_required,min_processes),UPDATE(runtime_required,min_processes) ON fundacao.compute_pools TO datacube_app;
CREATE TABLE fundacao.compute_processes (
 tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
 process_id fundacao.identifier NOT NULL, pool_id fundacao.identifier NOT NULL,
 worker_id fundacao.identifier NOT NULL, generation fundacao.identifier NOT NULL,
 container_id text, fingerprint text NOT NULL, memory_bytes bigint NOT NULL CHECK(memory_bytes>0),
 state text NOT NULL CHECK(state IN ('creating','ready','bound','removing','removed')),
 run_id fundacao.identifier, attempt_id fundacao.identifier, fencing_token bigint,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), heartbeat_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,workspace_id,process_id),
 CHECK(state<>'bound' OR (attempt_id IS NOT NULL AND run_id IS NOT NULL AND fencing_token IS NOT NULL))
);
ALTER TABLE fundacao.compute_processes ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.compute_processes FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fundacao.compute_processes USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT,UPDATE ON fundacao.compute_processes TO datacube_app;
CREATE INDEX compute_processes_live ON fundacao.compute_processes(tenant_id,workspace_id,pool_id) WHERE state<>'removed';
CREATE POLICY system_compute_process_scan ON fundacao.compute_pools FOR SELECT TO datacube_system USING(true);
GRANT SELECT(tenant_id) ON fundacao.compute_processes TO datacube_system;
CREATE POLICY system_process_scan ON fundacao.compute_processes FOR SELECT TO datacube_system USING(state<>'removed');
GRANT SELECT(state) ON fundacao.compute_processes TO datacube_system;
CREATE FUNCTION fundacao.compute_process_tenants() RETURNS TABLE(tenant_id text)
 LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,fundacao AS $$
 SELECT DISTINCT p.tenant_id::text FROM fundacao.compute_pools p
 UNION SELECT DISTINCT p.tenant_id::text FROM fundacao.compute_processes p WHERE p.state<>'removed'
 $$;
REVOKE ALL ON FUNCTION fundacao.compute_process_tenants() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fundacao.compute_process_tenants() TO datacube_system;
-- Drainage also needs to return to the scheduler after removal by dispatcher, without depending on GET.
CREATE OR REPLACE FUNCTION fundacao.compute_lifecycle_tenants() RETURNS TABLE(tenant_id text)
 LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,fundacao AS $$
 SELECT DISTINCT p.tenant_id::text FROM fundacao.compute_pools p
 WHERE p.deleted_at IS NULL AND (p.state IN ('starting','draining') OR (p.state='ready' AND p.auto_stop_minutes>0))
 $$;
RESET ROLE;
-- Serverless maintains zero processes in the absence of work; warehouses keep Min=1.
UPDATE fundacao.compute_pools SET min_processes=0 WHERE pool_id IN ('compact-python','compact-duckdb') AND created_by='installation-cli';
