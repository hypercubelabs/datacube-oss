-- transformacao/0038: New query is saved, still without SQL (release port, A5 navigation). In Databricks, opening SQL Editor from the menu already creates the query
-- on the server and the address is valid from the beginning; here the SQL Editor does the same and the query starts empty. Run a query without SQL continues
-- service refused (platform/queries). 100.000 character limit does not change.
SET LOCAL ROLE transformacao_owner;
ALTER TABLE transformacao.queries DROP CONSTRAINT queries_sql_text_check;
ALTER TABLE transformacao.queries ADD CONSTRAINT queries_sql_text_check CHECK (length(sql_text) <= 100000);
-- FORCE RLS and grants come from the table.
RESET ROLE;
