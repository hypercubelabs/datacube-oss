-- transformacao/0040, DAT-277 (ALR-17): comments in the alert editor, in the same single comment piece (kind alert).
SET LOCAL ROLE transformacao_owner;
ALTER TABLE transformacao.comment_threads DROP CONSTRAINT comment_threads_kind_check;
ALTER TABLE transformacao.comment_threads ADD CONSTRAINT comment_threads_kind_check CHECK(kind IN ('query','notebook','object','alert'));
RESET ROLE;
