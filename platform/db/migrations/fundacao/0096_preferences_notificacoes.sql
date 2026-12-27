-- DAT-248 (SET-05) Settings › User › Notifications: which e-mails does the person himself/herself want to receive (dashboard signature, new model version).
-- No value = default (all connected). Same line of preferences as the person: RLS forced and owner (fundacao.preferences) already worth.
SET LOCAL ROLE fundacao_owner;
ALTER TABLE fundacao.preferences ADD COLUMN notifications jsonb CHECK (notifications IS NULL OR (jsonb_typeof(notifications)='object'));
RESET ROLE;
