-- DAT-290: The new workspace is born with factory computing (engines, runtimes, installer pools and the definition of intake validation).
-- This is part of the sown set: an empty workspace can still be deleted by account (dados/0083, ADR-28 5a slice).
-- Same function, with new predicates equal to those of the server (platform/api/src/modules/account-workspace-purge.ts). Pool created by
-- a person and any run remain content: the server refuses before, and the foreign key of fundacao.runs prevents erasing the pool.
SET LOCAL ROLE fundacao_owner;
CREATE OR REPLACE FUNCTION fundacao.purge_empty_workspace(p_tenant text, p_workspace text) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$ DECLARE
 me text := nullif(current_setting('app.tenant_id', true), '');
 extra integer;
 n integer;
 total integer := 0;
BEGIN
 IF p_tenant IS NULL OR p_tenant IS DISTINCT FROM me THEN
  RAISE EXCEPTION 'purge_empty_workspace: tenant fora da sessão' USING ERRCODE = '42501';
 END IF;
 IF p_workspace IS NULL OR p_workspace = 'default' THEN
  RAISE EXCEPTION 'purge_empty_workspace: o workspace default não pode ser excluído' USING ERRCODE = '22023';
 END IF;
 IF nullif(current_setting('app.workspace_id', true), '') IS DISTINCT FROM p_workspace
    OR nullif(current_setting('app.identity_workspace', true), '') IS DISTINCT FROM p_workspace THEN
  RAISE EXCEPTION 'purge_empty_workspace: a sessão precisa estar presa ao workspace excluído' USING ERRCODE = '42501';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM fundacao.workspaces w WHERE w.tenant_id = p_tenant AND w.workspace_id = p_workspace) THEN
  RAISE EXCEPTION 'purge_empty_workspace: workspace não registrado' USING ERRCODE = '22023';
 END IF;
 -- Reconference of the tables sown in part: any line outside the sown set is content and the function does not delete anything.
 extra := (SELECT count(*) FROM fundacao.assets a WHERE a.tenant_id = p_tenant AND a.workspace_id = p_workspace
            AND NOT (a.kind = 'folder' AND a.workspace_role IS NOT NULL));
 IF extra > 0 THEN RAISE EXCEPTION 'purge_empty_workspace: fundacao.assets tem % linha(s) fora do conjunto semeado', extra USING ERRCODE = '22023'; END IF;
 extra := (SELECT count(*) FROM fundacao.policies p WHERE p.tenant_id = p_tenant AND p.workspace_id = p_workspace
            AND NOT ((p.policy_id LIKE 'installation-admin-%' AND p.subject_kind = 'group' AND p.subject_id = 'admin')
                  OR (p.policy_id LIKE 'ws-home-%' AND p.resource_kind = 'folder')
                  OR (p.policy_id = 'workspace-shared-users' AND p.resource_kind = 'folder')
                  OR (p.policy_id LIKE 'share-%' AND p.subject_kind = 'group' AND p.subject_id = 'users'
                      AND p.resource_kind IN ('catalog', 'schema') AND p.resource_id IN ('workspace', 'workspace.default'))
                  OR (p.policy_id LIKE 'users-use-pool-%' AND p.subject_kind = 'group' AND p.subject_id = 'users' AND p.resource_kind = 'compute_pool')
                  OR (p.policy_id LIKE 'owner-read-pool-%' AND p.subject_kind = 'service' AND p.subject_id = 'installation-cli' AND p.resource_kind = 'compute_pool')));
 IF extra > 0 THEN RAISE EXCEPTION 'purge_empty_workspace: fundacao.policies tem % linha(s) fora do conjunto semeado', extra USING ERRCODE = '22023'; END IF;
 extra := (SELECT count(*) FROM fundacao.workspace_groups g WHERE g.tenant_id = p_tenant AND g.workspace_id = p_workspace AND g.group_id NOT IN ('admin', 'users'));
 IF extra > 0 THEN RAISE EXCEPTION 'purge_empty_workspace: fundacao.workspace_groups tem % linha(s) fora do conjunto semeado', extra USING ERRCODE = '22023'; END IF;
 extra := (SELECT count(*) FROM dados.catalogs c WHERE c.tenant_id = p_tenant AND c.workspace_id = p_workspace AND c.catalog_name <> 'workspace');
 IF extra > 0 THEN RAISE EXCEPTION 'purge_empty_workspace: dados.catalogs tem % linha(s) fora do conjunto semeado', extra USING ERRCODE = '22023'; END IF;
 extra := (SELECT count(*) FROM dados.schemas s WHERE s.tenant_id = p_tenant AND s.workspace_id = p_workspace AND NOT (s.catalog_name = 'workspace' AND s.schema_name = 'default'));
 IF extra > 0 THEN RAISE EXCEPTION 'purge_empty_workspace: dados.schemas tem % linha(s) fora do conjunto semeado', extra USING ERRCODE = '22023'; END IF;
 extra := (SELECT count(*) FROM dados.catalog_aliases l WHERE l.tenant_id = p_tenant AND l.workspace_id = p_workspace AND l.alias <> 'workspace');
 IF extra > 0 THEN RAISE EXCEPTION 'purge_empty_workspace: dados.catalog_aliases tem % linha(s) fora do conjunto semeado', extra USING ERRCODE = '22023'; END IF;
 extra := (SELECT count(*) FROM dados.catalog_workspace_bindings b WHERE b.tenant_id = p_tenant
            AND (b.consumer_workspace_id = p_workspace OR b.catalog_id IN (SELECT c.catalog_id FROM dados.catalogs c WHERE c.tenant_id = p_tenant AND c.workspace_id = p_workspace))
            AND NOT (b.consumer_workspace_id = p_workspace AND b.catalog_id IN (SELECT c.catalog_id FROM dados.catalogs c WHERE c.tenant_id = p_tenant AND c.workspace_id = p_workspace AND c.catalog_name = 'workspace')));
 IF extra > 0 THEN RAISE EXCEPTION 'purge_empty_workspace: dados.catalog_workspace_bindings tem % linha(s) fora do conjunto semeado', extra USING ERRCODE = '22023'; END IF;
 extra := (SELECT count(*) FROM fundacao.compute_pools c WHERE c.tenant_id = p_tenant AND c.workspace_id = p_workspace
            AND NOT (coalesce(c.created_by, '') = 'installation-cli' AND coalesce(c.created_by_kind, '') = 'service'));
 IF extra > 0 THEN RAISE EXCEPTION 'purge_empty_workspace: fundacao.compute_pools tem % linha(s) fora do conjunto semeado', extra USING ERRCODE = '22023'; END IF;
 extra := (SELECT count(*) FROM fundacao.artifacts a WHERE a.tenant_id = p_tenant AND a.workspace_id = p_workspace
            AND NOT (a.kind = 'runtime' OR a.artifact_id LIKE 'ingest-validate-%'));
 IF extra > 0 THEN RAISE EXCEPTION 'purge_empty_workspace: fundacao.artifacts tem % linha(s) fora do conjunto semeado', extra USING ERRCODE = '22023'; END IF;

 -- Telemetry and derivatives (some together, never count as content), then the sown set: children before parents, the last record.
 DELETE FROM fundacao.user_activity u WHERE u.tenant_id = p_tenant AND u.workspace_id = p_workspace;
 GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
 DELETE FROM fundacao.search_index i WHERE i.tenant_id = p_tenant AND i.workspace_id = p_workspace;
 GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
 DELETE FROM fundacao.policies p WHERE p.tenant_id = p_tenant AND p.workspace_id = p_workspace
   AND ((p.policy_id LIKE 'installation-admin-%' AND p.subject_kind = 'group' AND p.subject_id = 'admin')
     OR (p.policy_id LIKE 'ws-home-%' AND p.resource_kind = 'folder')
     OR (p.policy_id = 'workspace-shared-users' AND p.resource_kind = 'folder')
     OR (p.policy_id LIKE 'share-%' AND p.subject_kind = 'group' AND p.subject_id = 'users'
         AND p.resource_kind IN ('catalog', 'schema') AND p.resource_id IN ('workspace', 'workspace.default'))
                  OR (p.policy_id LIKE 'users-use-pool-%' AND p.subject_kind = 'group' AND p.subject_id = 'users' AND p.resource_kind = 'compute_pool')
                  OR (p.policy_id LIKE 'owner-read-pool-%' AND p.subject_kind = 'service' AND p.subject_id = 'installation-cli' AND p.resource_kind = 'compute_pool'));
 GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
 DELETE FROM fundacao.compute_pools x WHERE x.tenant_id = p_tenant AND x.workspace_id = p_workspace;
 GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
 DELETE FROM fundacao.runtime_versions x WHERE x.tenant_id = p_tenant AND x.workspace_id = p_workspace;
 GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
 DELETE FROM fundacao.artifacts x WHERE x.tenant_id = p_tenant AND x.workspace_id = p_workspace;
 GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
 DELETE FROM fundacao.engines x WHERE x.tenant_id = p_tenant AND x.workspace_id = p_workspace;
 GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
 DELETE FROM fundacao.assets a WHERE a.tenant_id = p_tenant AND a.workspace_id = p_workspace AND a.kind = 'folder' AND a.workspace_role IS NOT NULL;
 GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
 DELETE FROM fundacao.memberships m WHERE m.tenant_id = p_tenant AND m.workspace_id = p_workspace;
 GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
 DELETE FROM fundacao.workspace_groups g WHERE g.tenant_id = p_tenant AND g.workspace_id = p_workspace AND g.group_id IN ('admin', 'users');
 GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
 DELETE FROM dados.catalog_workspace_bindings b WHERE b.tenant_id = p_tenant AND b.consumer_workspace_id = p_workspace
   AND b.catalog_id IN (SELECT c.catalog_id FROM dados.catalogs c WHERE c.tenant_id = p_tenant AND c.workspace_id = p_workspace AND c.catalog_name = 'workspace');
 GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
 DELETE FROM dados.catalog_aliases l WHERE l.tenant_id = p_tenant AND l.workspace_id = p_workspace AND l.alias = 'workspace';
 GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
 DELETE FROM dados.schemas s WHERE s.tenant_id = p_tenant AND s.workspace_id = p_workspace AND s.catalog_name = 'workspace' AND s.schema_name = 'default';
 GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
 DELETE FROM dados.catalogs c WHERE c.tenant_id = p_tenant AND c.workspace_id = p_workspace AND c.catalog_name = 'workspace';
 GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
 DELETE FROM fundacao.workspace_settings t WHERE t.tenant_id = p_tenant AND t.workspace_id = p_workspace;
 GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
 DELETE FROM fundacao.workspaces w WHERE w.tenant_id = p_tenant AND w.workspace_id = p_workspace;
 GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
 RETURN total;
END $$;
RESET ROLE;
