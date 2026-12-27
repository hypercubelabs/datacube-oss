-- Deploy from Git repository (CMP-06): the source remains immutable snapshot (files + digest); source_git only save the source reference (URL without
-- credentials, requested reference and commit solved). No token comes in here: he lives in the vault and is only opened during the clone.
SET LOCAL ROLE aplicacoes_owner;
ALTER TABLE aplicacoes.hosted_app_deployments
 DROP CONSTRAINT hosted_app_deployments_source_kind_check,
 ADD CONSTRAINT hosted_app_deployments_source_kind_check CHECK (source_kind IN ('template','files','workspace','git')),
 ADD COLUMN source_git jsonb,
 ADD CONSTRAINT hosted_app_deployments_source_git_check CHECK ((source_kind='git')=(source_git IS NOT NULL) AND (source_git IS NULL OR (jsonb_typeof(source_git)='object' AND pg_column_size(source_git) <= 8192 AND NOT (source_git ? 'token') AND NOT (source_git ? 'authorization'))));
RESET ROLE;
