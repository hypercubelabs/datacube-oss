SET LOCAL ROLE fundacao_owner;
ALTER TABLE fundacao.search_index DROP CONSTRAINT search_index_title_check;
ALTER TABLE fundacao.search_index ADD CONSTRAINT search_index_title_check
 CHECK (length(title) BETWEEN 1 AND CASE WHEN resource_kind='job' THEN 4096 ELSE 256 END);
RESET ROLE;
