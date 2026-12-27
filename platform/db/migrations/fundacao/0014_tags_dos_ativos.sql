-- DAT-67: tags belong to the canonical active fundacao.assets; there is no parallel table.
SET LOCAL ROLE fundacao_owner;
CREATE FUNCTION fundacao.valid_asset_tags(value text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE
RETURN coalesce(cardinality(value) <= 20 AND (array_ndims(value) = 1 OR cardinality(value) = 0)
  AND NOT EXISTS (SELECT 1 FROM unnest(value) tag WHERE tag IS NULL OR length(tag) NOT BETWEEN 1 AND 64
    OR tag <> btrim(tag) OR tag ~ '[[:cntrl:]]')
  AND cardinality(value) = (SELECT count(DISTINCT tag) FROM unnest(value) tag), false);
ALTER TABLE fundacao.assets ADD COLUMN tags text[] NOT NULL DEFAULT '{}';
ALTER TABLE fundacao.assets ADD CONSTRAINT asset_tags_valid CHECK (fundacao.valid_asset_tags(tags));
ALTER TABLE fundacao.assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.assets FORCE ROW LEVEL SECURITY;
GRANT UPDATE (tags) ON fundacao.assets TO datacube_app;
RESET ROLE;
