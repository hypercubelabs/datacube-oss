-- DAT-217: Delete Agent Studio agent. Agent exits list, chat and API; line, versions and conversations stay for audit and
-- callers that point to them. Addition: Today's agents get zero `deleted_at` and nothing changes for them.
SET LOCAL ROLE tess_owner;
ALTER TABLE tess.studio_agents ADD COLUMN deleted_at timestamptz, ADD COLUMN deleted_by text,
  ADD CONSTRAINT studio_agents_deleted_check CHECK ((deleted_at IS NULL) = (deleted_by IS NULL));
RESET ROLE;
