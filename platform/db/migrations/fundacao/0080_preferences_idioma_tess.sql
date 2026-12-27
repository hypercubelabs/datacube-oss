-- Language in which Tess answers this person (referred to in English). Separated from the language of the interface (locale). No value = auto (interrogation language).
SET LOCAL ROLE fundacao_owner;
ALTER TABLE fundacao.preferences ADD COLUMN tess_reply_language text CHECK (tess_reply_language IN ('auto','pt','en','es'));
RESET ROLE;
