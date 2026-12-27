-- Deploy from Workspace folder (CMP-06): The source is an immutable snapshot (files + digest) taken in the deploy; the source folder is only as a reference.
SET LOCAL ROLE aplicacoes_owner;
ALTER TABLE aplicacoes.hosted_app_deployments
 DROP CONSTRAINT hosted_app_deployments_source_kind_check,
 ADD CONSTRAINT hosted_app_deployments_source_kind_check CHECK (source_kind IN ('template','files','workspace')),
 ADD COLUMN source_folder_id fundacao.identifier,
 ADD COLUMN source_folder_path text CHECK (source_folder_path IS NULL OR length(source_folder_path) <= 32768),
 ADD CONSTRAINT hosted_app_deployments_source_folder_check CHECK ((source_kind='workspace')=(source_folder_id IS NOT NULL AND source_folder_path IS NOT NULL));
RESET ROLE;
