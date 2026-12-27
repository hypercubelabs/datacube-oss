SET LOCAL ROLE tess_owner;
ALTER TABLE tess.experiments ADD COLUMN autolog_notebook_id fundacao.identifier;
CREATE UNIQUE INDEX experiment_autolog_notebook
 ON tess.experiments(tenant_id,workspace_id,owner_subject_id,autolog_notebook_id)
 WHERE autolog_notebook_id IS NOT NULL AND deleted_at IS NULL;
GRANT UPDATE(autolog_notebook_id) ON tess.experiments TO datacube_app;
RESET ROLE;
