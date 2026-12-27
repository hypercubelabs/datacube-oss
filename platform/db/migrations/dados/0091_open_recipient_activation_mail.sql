-- CAT-07: e-mail activation of the Open recipient. Keep only the address reported and the reference of the queued delivery;
-- the activation link (signed capacity) is mounted at the time of upload and never stays on the database, queue or log.
-- Static SQL, without EXECUTE or SELECT INTO.
SET LOCAL ROLE dados_owner;
ALTER TABLE dados.open_share_recipients ADD COLUMN email text
 CHECK (email IS NULL OR (length(email)<=254 AND email ~ '^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$'));
ALTER TABLE dados.open_share_recipient_activations ADD COLUMN mail_delivery_id fundacao.identifier;
RESET ROLE;
