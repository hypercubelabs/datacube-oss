-- DAT-244: "Notification frequency: Once". A Triggered review only notifys when entering Triggered; the following,
-- until status returns to OK, are Triggered without notification. The notification remains unique from Triggered.
SET LOCAL ROLE acoes_owner;
ALTER TABLE acoes.alert_history DROP CONSTRAINT alert_history_check1;
ALTER TABLE acoes.alert_history ADD CONSTRAINT alert_history_notification_check CHECK (notification_at IS NULL OR status = 'triggered');
RESET ROLE;
