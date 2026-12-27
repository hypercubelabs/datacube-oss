-- DAT-228: Only view configuration in the immutable version; no result line.
SET LOCAL ROLE transformacao_owner;
ALTER TABLE transformacao.queries ADD COLUMN visualizations jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(visualizations)='array');
-- FORCE RLS and append-only grants inherited from the table.
RESET ROLE;
