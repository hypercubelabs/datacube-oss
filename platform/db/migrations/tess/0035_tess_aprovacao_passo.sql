-- DAT-48/51: In Ask first mode the invocation to `awaiting_approval` until the person approves or rejects the step.
-- The resumption point (`checkpoint`) only keeps what is necessary to continue; the sources are read again, with the person's ACL, when resuming.
-- Forgotten conversation erases the invocations (existing trigger), and with them the point of resumption.
SET LOCAL ROLE tess_owner;
ALTER TABLE tess.agent_invocations DROP CONSTRAINT agent_invocations_state_check;
ALTER TABLE tess.agent_invocations ADD CONSTRAINT agent_invocations_state_check CHECK (state IN ('running','succeeded','failed','cancelled','awaiting_approval'));
ALTER TABLE tess.agent_invocations ADD COLUMN checkpoint jsonb CHECK (checkpoint IS NULL OR jsonb_typeof(checkpoint)='object');
-- A conversation has at most an active invocation: in progress or waiting for approval.
DROP INDEX tess.tess_conversation_running;
CREATE UNIQUE INDEX tess_conversation_running ON tess.agent_invocations (tenant_id,workspace_id,conversation_id) WHERE state IN ('running','awaiting_approval');
GRANT UPDATE (checkpoint,created_at) ON tess.agent_invocations TO datacube_app;
RESET ROLE;
