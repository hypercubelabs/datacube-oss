-- R3B (DAT-276, DSH-18): dashboard subscribers: workspace people and notification destinations, warned after
-- each update. The schedules that already exist are without subscribers, as before.
SET LOCAL ROLE aplicacoes_dashboards_owner;
ALTER TABLE aplicacoes_dashboards.dashboard_schedules ADD COLUMN subscribers jsonb NOT NULL DEFAULT '[]'::jsonb
  CHECK (jsonb_typeof(subscribers) = 'array' AND jsonb_array_length(subscribers) <= 100);
RESET ROLE;
