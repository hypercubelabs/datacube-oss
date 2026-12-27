-- R3B (DAT-277, ALR-10): Microsoft Teams and PagerDuty notification destinations, such as Databricks. They are webhooks below: Teams
-- guard the channel URL and PagerDuty the integration key (Ap API events v2), both only in the vault. Existing destinations do not change.
SET LOCAL ROLE acoes_owner;
ALTER TABLE acoes.notification_destinations DROP CONSTRAINT notification_destinations_type_check;
ALTER TABLE acoes.notification_destinations ADD CONSTRAINT notification_destinations_type_check CHECK (type IN ('email','slack','webhook','teams','pagerduty'));
RESET ROLE;
