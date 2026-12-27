-- DAT-48/51: Global Tess. Canceling an invocation in progress leaves the `cancelled` receipt (never successful) and the history list per person.
SET LOCAL ROLE tess_owner;
ALTER TABLE tess.agent_invocations DROP CONSTRAINT agent_invocations_state_check;
ALTER TABLE tess.agent_invocations ADD CONSTRAINT agent_invocations_state_check CHECK (state IN ('running','succeeded','failed','cancelled'));
CREATE INDEX tess_conversations_subject ON tess.conversations (tenant_id, workspace_id, subject_id);
RESET ROLE;
