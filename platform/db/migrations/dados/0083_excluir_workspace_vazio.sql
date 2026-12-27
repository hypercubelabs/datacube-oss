-- DAT-248 / ADR-28 (slice 5a): delete a VAZIO workspace by account (DELETE /v1/account/workspaces/{id}).
-- The role of the application does not win DELETE in any table: fundacao.workspaces and fundacao.policies are conta/metastore (without RLS by
-- workspace) and a broad DELETE would achieve another workspace. Purging is a narrow SECURITY DEFINER function, nowner fundacao_owner, which
-- deletes only the set sown by the provisioning and the assignment of administrator, with the same predicates of the server, refuses default,
-- requires the session attached to workspace (app.workspace_id and app.identity_workspace) and reconvenes tables sown in part.
-- VAZIO PROVA is on the server (fail-closed will run from every table with workspace_id, only SELECT before and after,
-- in the same transaction): called off-course, the function deletes the sown set even if workspace has content in other tables.
-- only the role of the application to run and only the route DELETE /v1/account/workspaces/{id} flame. Refuses with SQLSTATE 22023 (the
-- server returns 409 workspace_not_empty) when a partially sown table has line out of the set.
-- Lives in the given group because it plays dados.catalogs, dados.schemas, dados.catalog_aliases and dados.catalog_workspace_bindings.
SET LOCAL ROLE dados_owner;
GRANT SELECT, DELETE ON dados.catalogs, dados.schemas, dados.catalog_aliases, dados.catalog_workspace_bindings TO fundacao_owner;
RESET ROLE;

SET LOCAL ROLE fundacao_owner;
CREATE FUNCTION fundacao.purge_empty_workspace(p_tenant text, p_workspace text) RETURNS integer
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
                      AND p.resource_kind IN ('catalog', 'schema') AND p.resource_id IN ('workspace', 'workspace.default'))));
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
         AND p.resource_kind IN ('catalog', 'schema') AND p.resource_id IN ('workspace', 'workspace.default')));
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
REVOKE ALL ON FUNCTION fundacao.purge_empty_workspace(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fundacao.purge_empty_workspace(text, text) TO datacube_app;
RESET ROLE;
