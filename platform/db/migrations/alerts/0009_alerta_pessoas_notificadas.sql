-- DAT-277 (R2A, ALR-10): Notify of the alert also warns people of workspace, by e-mail of the registration.
-- The evaluation records, next to the destinations, the result of sending to each person (a queued delivery or the reason for the failure).
SET LOCAL ROLE acoes_owner;
ALTER TABLE acoes.alert_history ADD COLUMN notification_users jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(notification_users) = 'array');
GRANT UPDATE (notification_users) ON acoes.alert_history TO datacube_app;
RESET ROLE;
