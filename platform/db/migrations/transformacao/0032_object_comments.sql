SET LOCAL ROLE transformacao_owner;
ALTER TABLE transformacao.comment_threads DROP CONSTRAINT comment_threads_kind_check;
ALTER TABLE transformacao.comment_threads ADD CONSTRAINT comment_threads_kind_check CHECK(kind IN ('query','notebook','object'));
RESET ROLE;
