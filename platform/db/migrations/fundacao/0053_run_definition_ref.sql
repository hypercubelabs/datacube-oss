-- Keeping the effectively resolved reference avoids assigning two identical SQLs to the wrong object.
SET LOCAL ROLE fundacao_owner;
ALTER TABLE fundacao.runs ADD COLUMN definition_ref jsonb CHECK(definition_ref IS NULL OR jsonb_typeof(definition_ref)='object');
GRANT INSERT(definition_ref) ON fundacao.runs TO datacube_app;
CREATE INDEX runs_lineage_definition ON fundacao.runs(tenant_id,workspace_id,(definition_ref->>'kind'),(definition_ref->>'id')) WHERE definition_ref IS NOT NULL;
RESET ROLE;
-- Legacy only receives reference when there is exactly one corresponding artifact. Ambigity
-- does not produce invented name; run and other captured bindings remain available.
UPDATE fundacao.runs r SET definition_ref=d.ref FROM (
 SELECT r.tenant_id,r.workspace_id,r.run_id,
  jsonb_build_object('tenantId',r.tenant_id,'workspaceId',r.workspace_id,'kind',min(a.kind),'id',min(a.artifact_id::text),'version',min(a.version)) AS ref
 FROM fundacao.runs r JOIN fundacao.artifacts a ON a.tenant_id=r.tenant_id AND a.workspace_id=r.workspace_id
  AND a.manifest->>'digest'=r.spec->>'definitionDigest'
 GROUP BY r.tenant_id,r.workspace_id,r.run_id HAVING count(*)=1
) d WHERE r.tenant_id=d.tenant_id AND r.workspace_id=d.workspace_id AND r.run_id=d.run_id;
