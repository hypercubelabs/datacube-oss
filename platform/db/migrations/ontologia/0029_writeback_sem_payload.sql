-- ontologia/0029 (DAT-345): Overlay's attempt stops storing all lines in a jsonb cell.
-- With 260 thousand objects the payload did not fit in the dispatcher's heap or a cell. Now the lines leave writeback_entries per cursor, straight to the
-- Parquet file of the preparation; the digest of what was sent is saved with metadata_digest, when the file is already ready and does not change.
-- Only relax two columns: the old attempts stay as they are. Return: the previous code does not complete attempt without payload; publish before returning.
SET LOCAL ROLE ontologia_owner;
ALTER TABLE ontologia.writeback_attempts ALTER COLUMN payload DROP NOT NULL;
ALTER TABLE ontologia.writeback_attempts ALTER COLUMN payload_digest DROP NOT NULL;
RESET ROLE;
