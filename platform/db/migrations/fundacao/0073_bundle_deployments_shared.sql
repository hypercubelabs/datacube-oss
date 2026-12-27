-- DAT-248 (WSP-02, round 3): bundles with shared deployment in production, YAML permissions and resource removal.
-- Additive: existing lines are as deployments per person (scope 'user'), with the same jobs. In production the link becomes one by folder
-- + target + resource (scope 'shared'); permissions guard what the bundle has granted in the job, to revoke what comes out of YAML.
-- Deploy deletes the link from the feature taken from YAML and Destroy erases the ones from the target: the table wins DELETE for the role of the application.
SET LOCAL ROLE fundacao_owner;

ALTER TABLE fundacao.bundle_deployments
  ADD COLUMN scope text NOT NULL DEFAULT 'user' CHECK (scope IN ('user', 'shared')),
  ADD COLUMN permissions jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(permissions) = 'array' AND jsonb_array_length(permissions) <= 100);
ALTER TABLE fundacao.bundle_deployments DROP CONSTRAINT bundle_deployments_pkey;
CREATE UNIQUE INDEX bundle_deployments_user_key ON fundacao.bundle_deployments (tenant_id, workspace_id, folder_id, target, subject_id, resource_key) WHERE scope = 'user';
CREATE UNIQUE INDEX bundle_deployments_shared_key ON fundacao.bundle_deployments (tenant_id, workspace_id, folder_id, target, resource_key) WHERE scope = 'shared';
GRANT DELETE ON fundacao.bundle_deployments TO datacube_app;
RESET ROLE;
