-- DAT-248 (W01 proof): 0089's backfill recorded created_at from `default` with the migration clock, not the installation (in
-- 8470, "Nov 2" for a 22/10 installation). Corrects with the smallest between the oldest membership of workspace and the value
-- current (workspace_settings do not save creation date).Static SQL;Idempotent: only changes line with previous membership.
UPDATE fundacao.workspaces w
   SET created_at = m.oldest
  FROM (SELECT tenant_id, workspace_id, min(created_at) AS oldest FROM fundacao.memberships GROUP BY tenant_id, workspace_id) m
 WHERE m.tenant_id = w.tenant_id AND m.workspace_id = w.workspace_id AND m.oldest < w.created_at;
