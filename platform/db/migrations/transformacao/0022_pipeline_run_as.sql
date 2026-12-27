-- DAT-101: separate who starts from the identity fixed to run the pipeline.
SET LOCAL ROLE transformacao_owner;
ALTER TABLE transformacao.pipeline_executions ADD COLUMN run_as jsonb
  CHECK(run_as IS NULL OR jsonb_typeof(run_as)='object');
RESET ROLE;
-- Preserve the legacy real executor, proven by the first run. No proof, null;
-- an advance does not quietly assume the identity of the current owner.
UPDATE transformacao.pipeline_executions e SET run_as=r.spec->'principal'
FROM fundacao.runs r WHERE r.tenant_id=e.tenant_id AND r.workspace_id=e.workspace_id
  AND r.run_id=e.steps->0->'run'->>'id' AND r.subject_id=e.subject_id
  AND r.spec->'principal'->>'tenantId'=r.tenant_id
  AND r.spec->'principal'->>'workspaceId'=r.workspace_id
  AND r.spec->'principal'->>'subjectId'=r.subject_id
  AND r.spec->'principal'->>'subjectKind' IN ('human','service');
