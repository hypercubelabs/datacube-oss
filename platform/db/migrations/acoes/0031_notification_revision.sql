-- New deliveries shall keep the review of the authorised destination in line.
SET LOCAL ROLE acoes_owner;
ALTER TABLE acoes.notification_deliveries ADD COLUMN destination_revision integer CHECK (destination_revision>0);
RESET ROLE;
