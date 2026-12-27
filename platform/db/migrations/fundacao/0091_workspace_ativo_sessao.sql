-- DAT-248 / ADR-28 (slice 4): workspace active in the browser session and last workspace used per person.
-- browser_sessions.active_workspace: choice made by POST /auth/workspace (only valley with active membership; revalidated solution to each requirement).
-- local_accounts.last_workspace: Last workspace used by the person; it is as standard when nothing was requested.
SET LOCAL ROLE fundacao_owner;
ALTER TABLE fundacao.browser_sessions ADD COLUMN active_workspace fundacao.identifier;
ALTER TABLE fundacao.local_accounts ADD COLUMN last_workspace fundacao.identifier;
RESET ROLE;
