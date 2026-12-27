-- In addition, the alert preserves existing grants and includes ancestrais/tombstones.
SET LOCAL ROLE fundacao_owner;
CREATE OR REPLACE FUNCTION fundacao.asset_policy_targets(p_tenant text, p_workspace text, p_kind text, p_id text, p_operation text)
RETURNS TABLE (kind text, id text) LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = pg_catalog, fundacao AS $$
  WITH RECURSIVE chain AS (
    SELECT a.asset_id, a.kind, a.parent_id, a.workspace_role, a.deleted_at,
           ARRAY[a.asset_id::text] AS visited, 0 AS depth
      FROM fundacao.assets a
     WHERE a.tenant_id = p_tenant AND a.workspace_id = p_workspace AND a.asset_id = p_id AND (a.kind = p_kind OR p_kind='automation' AND a.kind='alert')
    UNION ALL
    SELECT p.asset_id, p.kind, p.parent_id, p.workspace_role, p.deleted_at, c.visited || p.asset_id::text, c.depth + 1
      FROM chain c JOIN fundacao.assets p ON p.tenant_id = p_tenant AND p.workspace_id = p_workspace AND p.asset_id = c.parent_id
     WHERE NOT p.asset_id::text = ANY(c.visited) AND c.depth < 127
  ), alive AS (
    SELECT NOT EXISTS (SELECT 1 FROM chain c WHERE c.deleted_at IS NOT NULL OR EXISTS (
      SELECT 1 FROM fundacao.deletion_ledger l WHERE l.tenant_id = p_tenant AND l.workspace_id = p_workspace AND l.resource_kind = c.kind AND l.resource_id = c.asset_id))
      AND (NOT EXISTS (SELECT 1 FROM chain) OR EXISTS (SELECT 1 FROM chain WHERE parent_id IS NULL))
      AND NOT EXISTS (SELECT 1 FROM fundacao.deletion_ledger l WHERE l.tenant_id = p_tenant AND l.workspace_id = p_workspace AND l.resource_kind = p_kind AND l.resource_id = p_id) AS ok
  )
  SELECT p_kind, p_id FROM alive WHERE ok AND p_tenant = nullif(current_setting('app.tenant_id', true), '')
  UNION
  SELECT 'automation', p_id FROM alive WHERE ok AND p_kind='alert' AND p_tenant=nullif(current_setting('app.tenant_id',true),'')
  UNION
  SELECT c.kind, c.asset_id::text FROM chain c, alive
   WHERE alive.ok AND c.depth > 0 AND c.kind = 'folder' AND coalesce(c.workspace_role, '') NOT IN ('root', 'users')
     AND p_operation IN ('read', 'write') AND p_tenant = nullif(current_setting('app.tenant_id', true), '');
$$;
ALTER TABLE fundacao.assets FORCE ROW LEVEL SECURITY;
RESET ROLE;
