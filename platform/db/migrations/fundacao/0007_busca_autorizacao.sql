-- fundacao/0007 adds authorization metadata to the search index (DAT-41).
-- When a different resource governs access to an item, the concept owner indexes that resource and its policy requirements.
-- Search reads only these columns and the ledger. It never queries another group's tables.
--   auth_kind, auth_id   identify the governing resource. Null selects the item's own resource_kind and resource_id.
--   auth_column          must appear in allowed_columns for the item to be visible. Null means no column requirement.
--   auth_unfiltered      excludes rules with row filters because the index lacks the data needed to evaluate them.
--   live_check           names the existence check registered by the owner. Unregistered checks hide the item.
-- The service calls the owner's in-process check for the IDs on each page. It excludes tombstones, deleted datasets or types,
-- and items with missing objects. The derived index alone cannot authorize access.
-- The database and platform/search enforce the same allowlist. An ontology object (resource_kind 'object') must use
-- its type's policy (auth_kind 'object-type', auth_id equal to the prefix before the first colon in the object ID).
-- It must require its identifying property, reject row filters and pass a live check. Other resources use their own
-- policies and leave the authorization columns empty. Indexers cannot grant broader access than the owner.
-- Adding another delegated resource requires changing the service allowlist and this constraint in a reviewed migration.

SET LOCAL ROLE fundacao_owner;

ALTER TABLE fundacao.search_index
  ADD COLUMN auth_kind       fundacao.identifier,
  ADD COLUMN auth_id         fundacao.identifier,
  ADD COLUMN auth_column     fundacao.identifier,
  ADD COLUMN auth_unfiltered boolean NOT NULL DEFAULT false,
  ADD COLUMN live_check      fundacao.identifier,
  ADD CONSTRAINT search_index_auth_target CHECK ((auth_kind IS NULL) = (auth_id IS NULL)),
  ADD CONSTRAINT search_index_authorizer CHECK (
    CASE WHEN resource_kind = 'object'
      THEN auth_kind = 'object-type' AND auth_id IS NOT NULL AND split_part(resource_id, ':', 1) = auth_id
           AND auth_column IS NOT NULL AND auth_unfiltered AND live_check IS NOT NULL
      ELSE auth_kind IS NULL AND auth_column IS NULL AND NOT auth_unfiltered AND live_check IS NULL
    END);

GRANT UPDATE (auth_kind, auth_id, auth_column, auth_unfiltered, live_check) ON fundacao.search_index TO datacube_app;

RESET ROLE;
