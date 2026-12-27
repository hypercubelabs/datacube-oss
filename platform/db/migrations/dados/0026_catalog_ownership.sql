SET LOCAL ROLE dados_owner;
ALTER TABLE dados.catalogs ADD COLUMN owner_kind text CHECK(owner_kind IN('human','service','group'));
ALTER TABLE dados.schemas ADD COLUMN owner_kind text CHECK(owner_kind IN('human','service','group'));
GRANT UPDATE(owner_subject_id,owner_kind) ON dados.catalogs,dados.schemas TO datacube_app;
-- The previous generation retains the identity of the successor to resolve historical governance.
ALTER TABLE dados.datasets ADD COLUMN superseded_by fundacao.identifier;
GRANT UPDATE(superseded_by) ON dados.datasets TO datacube_app;
CREATE INDEX imports_pending_replacement_target ON dados.imports(tenant_id,workspace_id,target_dataset_id) WHERE NOT applied AND target_dataset_id<>dataset_id;
-- The administrative migration runners execute the backfill of all tenants; the owner is NOBYPASSRLS.
RESET ROLE;
UPDATE dados.datasets d SET superseded_by=i.target_dataset_id FROM (
 SELECT DISTINCT ON(tenant_id,workspace_id,dataset_id) tenant_id,workspace_id,dataset_id,target_dataset_id
 FROM dados.imports WHERE applied AND target_dataset_id IS NOT NULL AND target_dataset_id<>dataset_id
 ORDER BY tenant_id,workspace_id,dataset_id,updated_at DESC,import_id DESC
) i WHERE d.tenant_id=i.tenant_id AND d.workspace_id=i.workspace_id AND d.dataset_id=i.dataset_id;
RESET ROLE;
