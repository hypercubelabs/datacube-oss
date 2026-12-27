ALTER TABLE fundacao.bundle_deployments
  DROP CONSTRAINT bundle_deployments_resource_kind_check,
  ADD CONSTRAINT bundle_deployments_resource_kind_check CHECK (resource_kind IN ('job', 'pipeline', 'dashboard'));
