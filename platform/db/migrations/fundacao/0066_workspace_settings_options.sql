-- DAT-272 (SET): Settings › Workspace admin screen options (label, date and time formats, standard catalog, tokens, detailed audit...).
-- A jsonb document validated by the v1 contract (WorkspaceSettings); empty = patterns. Existing lines stay as they are.
SET LOCAL ROLE fundacao_owner;
ALTER TABLE fundacao.workspace_settings ADD COLUMN options jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(options) = 'object' AND octet_length(options::text) <= 65536);
RESET ROLE;
