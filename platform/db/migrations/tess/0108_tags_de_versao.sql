-- DAT-248 (MLX-11): tags of the version of a registered template, such as in Databricks (Add tags in the version list). Addition: new column
-- with empty pattern in every existing version; the version remains immutable in the rest (app can only change tags).
SET LOCAL ROLE tess_owner;
ALTER TABLE tess.registered_model_versions ADD COLUMN tags jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(tags)='array' AND jsonb_array_length(tags)<=50);
GRANT UPDATE(tags) ON tess.registered_model_versions TO datacube_app;
RESET ROLE;
