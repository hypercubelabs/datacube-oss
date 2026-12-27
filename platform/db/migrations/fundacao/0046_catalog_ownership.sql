-- S3: the explicit type avoids collision between a group and a person with the same identifier.
SET LOCAL ROLE fundacao_owner;
ALTER TABLE fundacao.assets ADD COLUMN owner_kind text CHECK(owner_kind IN('human','service','group'));
GRANT UPDATE(owner_subject_id,owner_kind) ON fundacao.assets TO datacube_app;
RESET ROLE;
