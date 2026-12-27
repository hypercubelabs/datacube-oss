// Summarize current logical snapshots. Keep this file free of imports so distribution/test/backup.test.mjs can
// compare the query with SNAPSHOTS_SQL in distribution/compose/config/backup-tool.sh on Windows without installing
// platform dependencies. A different summary after restoring PostgreSQL indicates an incomplete dump restore.
// Stop before admitting traffic.
export const snapshotsSql = `WITH latest AS (
  SELECT DISTINCT ON (tenant_id, workspace_id, dataset_id) tenant_id, workspace_id, dataset_id, snapshot_id, snapshot_digest
    FROM dados.datasets
   ORDER BY tenant_id, workspace_id, dataset_id, version_no DESC)
SELECT count(*)::int AS n,
       encode(sha256(convert_to(coalesce(string_agg(tenant_id || '|' || workspace_id || '|' || dataset_id || '|' || snapshot_id || '|' || snapshot_digest, E'\\n' ORDER BY tenant_id COLLATE "C", workspace_id COLLATE "C", dataset_id COLLATE "C"), ''), 'UTF8')), 'hex') AS digest
  FROM latest`;
