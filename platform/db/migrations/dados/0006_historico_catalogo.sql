-- DAT-69: Physical operation is evidence of new snapshot. Previous versions of this migration remain NULL;
-- this distinguishes historical absence from an append or overwrite that was not registered.
SET LOCAL ROLE dados_owner;

ALTER TABLE dados.datasets
  ADD COLUMN snapshot_operation text CHECK (snapshot_operation IN ('append', 'overwrite'));

GRANT SELECT (snapshot_operation) ON dados.datasets TO datacube_app;
GRANT INSERT (snapshot_operation) ON dados.datasets TO datacube_app;

RESET ROLE;
