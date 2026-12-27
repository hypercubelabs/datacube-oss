-- Effective context per version; NULL keeps old queries whose namespace was not registered.
SET LOCAL ROLE transformacao_owner;
ALTER TABLE transformacao.queries ADD COLUMN sql_context jsonb;
ALTER TABLE transformacao.queries ADD CONSTRAINT queries_sql_context_valid CHECK (
 sql_context IS NULL OR CASE WHEN jsonb_typeof(sql_context) = 'object' THEN (
  sql_context ?& ARRAY['catalog','schema']
  AND sql_context - 'catalog' - 'schema' = '{}'::jsonb
  AND jsonb_typeof(sql_context->'catalog') = 'string'
  AND jsonb_typeof(sql_context->'schema') = 'string'
  AND sql_context->>'catalog' ~ '^[a-z0-9][a-z0-9_]{0,62}$'
  AND sql_context->>'schema' ~ '^[a-z0-9][a-z0-9_]{0,62}$'
 ) ELSE false END
);
RESET ROLE;
