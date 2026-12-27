-- DELETE /v1/semantic-indexes/{id}: the index owner needs to be able to delete the line (chunks already had DELETE).
SET LOCAL ROLE tess_owner;
GRANT DELETE ON tess.semantic_indexes TO datacube_app;
RESET ROLE;
