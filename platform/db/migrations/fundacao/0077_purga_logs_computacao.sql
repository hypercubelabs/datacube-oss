-- DAT-248 (E6-20): Settings › Workspace admin › Advanced › "Permanently purge cluster logs", in Datacube: cleaning up the workspace computing
-- records, as Databricks does with driver logs and cluster metric portraits. The application continues without DELETE in these tables;
-- purging goes through this function, the table owner, with the RLS forced (session tenant).
--  - the metric picture of each completed execution (fundacao.run_profiles, the Query profile per operator);
--  - of the workers who have already left the pools (compute_processes removed), the operating record: container, printing of the configuration and run that
--    served. The hours of life (creation, last sign, memory) stay, because they are the consumption that Account Console › Usage soma.
-- Nothing in use comes out: running in progress and working live does not change. Returns both counts.
SET LOCAL ROLE fundacao_owner;
CREATE FUNCTION fundacao.purge_compute_logs(p_workspace text, OUT profiles integer, OUT processes integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, fundacao AS $$
BEGIN
  DELETE FROM fundacao.run_profiles p USING fundacao.runs r
   WHERE p.tenant_id = nullif(current_setting('app.tenant_id', true), '') AND p.workspace_id = p_workspace
     AND r.tenant_id = p.tenant_id AND r.workspace_id = p.workspace_id AND r.run_id = p.run_id
     AND r.state IN ('succeeded', 'failed', 'canceled', 'expired');
  GET DIAGNOSTICS profiles = ROW_COUNT;
  UPDATE fundacao.compute_processes
     SET container_id = NULL, run_id = NULL, attempt_id = NULL, fencing_token = NULL, fingerprint = 'purged'
   WHERE tenant_id = nullif(current_setting('app.tenant_id', true), '') AND workspace_id = p_workspace AND state = 'removed'
     AND (container_id IS NOT NULL OR run_id IS NOT NULL OR attempt_id IS NOT NULL OR fencing_token IS NOT NULL OR fingerprint <> 'purged');
  GET DIAGNOSTICS processes = ROW_COUNT;
END
$$;
REVOKE ALL ON FUNCTION fundacao.purge_compute_logs(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fundacao.purge_compute_logs(text) TO datacube_app;
RESET ROLE;
