-- DAT-248 (WSP-02, round 4): Job edition implanted by a bundle and bundle pipelines.
-- edit_mode, like Databricks jobs. UI_LOCKED (default; every job returns to it): the job page shows the bundle warning and locks the editing; in
-- development, what the person changes in the job itself returns to the YAML of the resource. EDITABLE: "Disconnect from source" released the
-- screen edit until the next deploy.
-- resource_kind: job (job_id is the job) or pipeline (resources.pipelines: job_id guard the id of the ETL and job_revision pipeline to review it).
-- The resource key is valid by type (resources.jobs.x and resources.pipelines.x can coexist, as in Databricks).
-- Additive: existing deployments are UI_LOCKED and job.
SET LOCAL ROLE fundacao_owner;

ALTER TABLE fundacao.bundle_deployments
  ADD COLUMN edit_mode text NOT NULL DEFAULT 'UI_LOCKED' CHECK (edit_mode IN ('UI_LOCKED', 'EDITABLE')),
  ADD COLUMN resource_kind text NOT NULL DEFAULT 'job' CHECK (resource_kind IN ('job', 'pipeline'));
DROP INDEX fundacao.bundle_deployments_user_key;
DROP INDEX fundacao.bundle_deployments_shared_key;
CREATE UNIQUE INDEX bundle_deployments_user_key ON fundacao.bundle_deployments (tenant_id, workspace_id, folder_id, target, subject_id, resource_kind, resource_key) WHERE scope = 'user';
CREATE UNIQUE INDEX bundle_deployments_shared_key ON fundacao.bundle_deployments (tenant_id, workspace_id, folder_id, target, resource_kind, resource_key) WHERE scope = 'shared';
CREATE INDEX bundle_deployments_job ON fundacao.bundle_deployments (tenant_id, workspace_id, job_id);

RESET ROLE;
