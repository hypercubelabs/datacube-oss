-- DAT-72: typed defaults are part of the unchanging version of the query.
SET LOCAL ROLE transformacao_owner;
ALTER TABLE transformacao.queries ADD COLUMN parameter_defaults jsonb;
RESET ROLE;
