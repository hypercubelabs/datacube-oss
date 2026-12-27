-- DAT-125: draft and life cycle on the existing head. Versions remain immutable;
-- logical exclusion keeps receipts and auditing and does not release the name for reuse.
SET LOCAL ROLE ontologia_owner;
ALTER TABLE ontologia.functions
  ADD COLUMN draft jsonb CHECK (draft IS NULL OR jsonb_typeof(draft) = 'object'),
  ADD COLUMN status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deprecated', 'deleted'));
GRANT UPDATE (draft, status) ON ontologia.functions TO datacube_app;
-- The table already has ENABLE/FORCE RLS and canonical_storage ontology-function.
ALTER TABLE ontologia.functions FORCE ROW LEVEL SECURITY;
CREATE TABLE ontologia.function_consumers (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  function_id fundacao.identifier NOT NULL,
  consumer_kind text NOT NULL CHECK (consumer_kind IN ('action','workshop','logic','agent')),
  consumer_id fundacao.identifier NOT NULL,
  consumer_name text NOT NULL CHECK (length(consumer_name) BETWEEN 1 AND 256),
  resource_kind fundacao.identifier NOT NULL,
  version text NOT NULL,
  notice text CHECK (notice IS NULL OR length(notice) <= 256),
  PRIMARY KEY (tenant_id,workspace_id,function_id,consumer_kind,consumer_id),
  FOREIGN KEY (tenant_id,workspace_id,function_id,version) REFERENCES ontologia.function_versions(tenant_id,workspace_id,function_id,version)
);
ALTER TABLE ontologia.function_consumers ENABLE ROW LEVEL SECURITY;
ALTER TABLE ontologia.function_consumers FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ontologia.function_consumers
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT,INSERT,UPDATE,DELETE ON ontologia.function_consumers TO datacube_app;
RESET ROLE;
