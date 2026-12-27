-- DAT-175 T3: "Skip to a faster answer". The person asks Tess to stop searching and respond with what you already have; the order is durable and the worker checks it in the next gate.
ALTER TABLE tess.agent_invocations ADD COLUMN finish_requested_at timestamptz;
ALTER TABLE tess.invocation_events DROP CONSTRAINT invocation_events_kind_check;
ALTER TABLE tess.invocation_events ADD CONSTRAINT invocation_events_kind_check CHECK (kind IN ('queued','started','step_started','step_completed','model_completed','awaiting_approval','approved','rejected','cancel_requested','finish_requested','cancelled','effect_uncertain','succeeded','failed','lease_expired'));
GRANT UPDATE (finish_requested_at) ON tess.agent_invocations TO datacube_app;
