-- Volume with owner group (DAT-248, CAT-23/CAT-25): Change owner of the volume accepts person, service or group, as catalog and schema.
-- Additive: Recorded owners (person or service) remain valid.
SET LOCAL ROLE dados_owner;

ALTER TABLE dados.volumes DROP CONSTRAINT volumes_owner_kind_check;
ALTER TABLE dados.volumes ADD CONSTRAINT volumes_owner_kind_check CHECK (owner_kind IN ('human','service','group'));
RESET ROLE;
