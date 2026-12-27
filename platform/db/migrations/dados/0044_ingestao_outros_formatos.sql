-- Other formats of Create or modify table (DAT-248, ING-04), such as Databricks ("Supported file formats: CSV, TSV, JSON, Avro, Parquet, text, XML, or
-- Excel"): text (one line per record), XML (the repeated elements below the root) and Avro (object container). TSV is the CSV with tabulation and does not change
-- nothing here. The file is read inside the sandbox (connectors/file/ingest.py); only the registered format of the upload wins the new values. Additive.
SET LOCAL ROLE dados_owner;

ALTER TABLE dados.imports DROP CONSTRAINT imports_file_format_check;
ALTER TABLE dados.imports ADD CONSTRAINT imports_file_format_check CHECK (file_format IN ('csv', 'json', 'parquet', 'xlsx', 'text', 'xml', 'avro'));
RESET ROLE;
