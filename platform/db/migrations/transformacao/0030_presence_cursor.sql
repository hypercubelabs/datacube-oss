-- DAT-138: where is the cursor of those who have the resource open (additive; presence remains ephemeral and UNLOGGED).
ALTER TABLE transformacao.resource_presence ADD COLUMN cursor jsonb;
