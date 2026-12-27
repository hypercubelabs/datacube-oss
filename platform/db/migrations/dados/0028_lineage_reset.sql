-- S6: Execution facts are immutable; a precise rename of cutoff persisted by dataset.
SET LOCAL ROLE dados_owner;
ALTER TABLE dados.datasets ADD COLUMN lineage_reset_at timestamptz;
GRANT UPDATE(lineage_reset_at) ON dados.datasets TO datacube_app;
RESET ROLE;
-- Previous S3 did not save dedicated timestamp. outputs=[] identifies reset (normal commits
-- always record output). Conservative cutoff of this migration avoids resurrecting old facts;
-- does not try to guess the historical instant of the rename from already reusable names.
WITH RECURSIVE reset_datasets AS (
 SELECT DISTINCT tenant_id,workspace_id,dataset_id FROM dados.lineage WHERE outputs='[]'::jsonb
 UNION SELECT d.tenant_id,d.workspace_id,d.superseded_by FROM dados.datasets d JOIN reset_datasets r
 ON d.tenant_id=r.tenant_id AND d.workspace_id=r.workspace_id AND d.dataset_id=r.dataset_id
 WHERE d.superseded_by IS NOT NULL
) UPDATE dados.datasets d SET lineage_reset_at=transaction_timestamp()
WHERE EXISTS(SELECT 1 FROM reset_datasets r WHERE r.tenant_id=d.tenant_id AND r.workspace_id=d.workspace_id AND r.dataset_id=d.dataset_id);
