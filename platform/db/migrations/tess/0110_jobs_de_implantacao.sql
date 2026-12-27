SET LOCAL ROLE tess_owner;
ALTER TABLE tess.registered_models ADD COLUMN deployment_job_id fundacao.identifier;
ALTER TABLE tess.registered_model_versions
 ADD COLUMN deployment_job_id fundacao.identifier,
 ADD COLUMN deployment_run_id fundacao.identifier,
 ADD CONSTRAINT model_deployment_pair CHECK ((deployment_job_id IS NULL) = (deployment_run_id IS NULL));
GRANT UPDATE(deployment_job_id) ON tess.registered_models TO datacube_app;
GRANT UPDATE(deployment_job_id,deployment_run_id) ON tess.registered_model_versions TO datacube_app;
RESET ROLE;
