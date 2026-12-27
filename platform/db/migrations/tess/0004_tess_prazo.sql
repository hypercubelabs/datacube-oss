-- DAT-44: Invocation start time, to expire call stuck and release the conversation.
SET LOCAL ROLE tess_owner;
ALTER TABLE tess.agent_invocations ADD COLUMN created_at timestamptz NOT NULL DEFAULT clock_timestamp();
RESET ROLE;
