-- R4D (CAT-26): External volume folders like in Databricks. "Create directory" saves the folder to the bucket (the marker: empty object finished
-- in /, as S3 represents an empty folder) and the empty folder has Delete. Each is an operation of the same function S3, by the isolated machine and
-- by gateway, with WRITE VOLUME. It only extends the list of types; the lines that already exist continue to be valid.
SET LOCAL ROLE dados_owner;

ALTER TABLE dados.external_volume_operations DROP CONSTRAINT external_volume_operations_kind_check;
ALTER TABLE dados.external_volume_operations ADD CONSTRAINT external_volume_operations_kind_check
  CHECK (kind IN ('list','read','write','delete','create_directory','delete_directory'));

RESET ROLE;
