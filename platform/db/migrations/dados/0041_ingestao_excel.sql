-- Excel Sheet (.xlsx) in file upload (Add data › Create table), as in Databricks ("Supported file formats: ... or Excel"): a tab turns a table. The
-- file is read inside the sandbox (connectors/file/ingest.py) as CSV; here only the registered format of the shipment gains the new value. Additive.
SET LOCAL ROLE dados_owner;

ALTER TABLE dados.imports DROP CONSTRAINT imports_file_format_check;
ALTER TABLE dados.imports ADD CONSTRAINT imports_file_format_check CHECK (file_format IN ('csv', 'json', 'parquet', 'xlsx'));
RESET ROLE;
