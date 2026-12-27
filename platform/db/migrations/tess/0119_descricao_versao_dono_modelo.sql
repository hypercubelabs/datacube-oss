-- DAT-248 (MLX-11): description of the version and change of owner of the registered model (Edit description and Change owner). Only grants UPDATE in two columns;
-- the version remains immutable in the rest and no table or column changes.
SET LOCAL ROLE tess_owner;
GRANT UPDATE(description) ON tess.registered_model_versions TO datacube_app;
GRANT UPDATE(owner_subject_id) ON tess.registered_models TO datacube_app;
RESET ROLE;
