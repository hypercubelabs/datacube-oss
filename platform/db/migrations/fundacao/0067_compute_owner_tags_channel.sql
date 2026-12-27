-- DAT-279 (CMP-08, CMP-09): owner, SQL warehouse Tags and Channel, as in Databricks.
-- Owner: "Assign new owner" changes the owner without erasing who created (created_by remains "Created by"); empty = who created.
-- Tags and Channel: Advanced options of the form. Existing lines are left with no tags and Current channel.
SET LOCAL ROLE fundacao_owner;
ALTER TABLE fundacao.compute_pools
  ADD COLUMN owner_subject_id fundacao.identifier,
  ADD COLUMN owner_kind text CHECK (owner_kind IN ('human','service')),
  ADD COLUMN tags jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(tags) = 'array' AND jsonb_array_length(tags) <= 45 AND octet_length(tags::text) <= 32768),
  ADD COLUMN channel text NOT NULL DEFAULT 'CHANNEL_NAME_CURRENT' CHECK (channel IN ('CHANNEL_NAME_CURRENT','CHANNEL_NAME_PREVIEW'));
ALTER TABLE fundacao.compute_pools ADD CONSTRAINT compute_owner_pair CHECK ((owner_subject_id IS NULL) = (owner_kind IS NULL));
GRANT UPDATE(owner_subject_id,owner_kind,tags,channel) ON fundacao.compute_pools TO datacube_app;
RESET ROLE;
