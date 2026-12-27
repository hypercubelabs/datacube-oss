-- DAT-248 (SET-16): Settings › Workspace admin › Advanced › "Permanently purge all revision history".
-- The notebook version history continues only from insertion to application (without direct DELETE). Purging goes through this function, the table
-- owner: deletes only the requested versions, never the current version of a notebook, and the forced RLS continues to be valid (session tenant).
SET LOCAL ROLE transformacao_owner;
CREATE FUNCTION transformacao.purge_notebook_revisions(p_workspace text, p_notebooks text[], p_versions integer[]) RETURNS integer
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, transformacao AS $$
  WITH target AS (SELECT t.notebook_id, t.version_no FROM unnest(p_notebooks, p_versions) AS t(notebook_id, version_no)),
  gone AS (
    DELETE FROM transformacao.notebook_versions v USING target t, transformacao.notebooks n
     WHERE v.tenant_id = nullif(current_setting('app.tenant_id', true), '') AND v.workspace_id = p_workspace
       AND v.notebook_id = t.notebook_id AND v.version_no = t.version_no
       AND n.tenant_id = v.tenant_id AND n.workspace_id = v.workspace_id AND n.notebook_id = v.notebook_id
       AND n.current_version <> 'v' || v.version_no
    RETURNING 1)
  SELECT count(*)::integer FROM gone
$$;
REVOKE ALL ON FUNCTION transformacao.purge_notebook_revisions(text, text[], integer[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION transformacao.purge_notebook_revisions(text, text[], integer[]) TO datacube_app;
RESET ROLE;
