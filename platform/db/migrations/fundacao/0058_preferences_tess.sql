-- DAT-48/51: Global Tess preferences (Docked/Side panel and standard approval mode) follow the person between browsers.
SET LOCAL ROLE fundacao_owner;
ALTER TABLE fundacao.preferences ADD COLUMN tess_panel_view text CHECK (tess_panel_view IN ('docked','side'));
ALTER TABLE fundacao.preferences ADD COLUMN tess_approval_mode text CHECK (tess_approval_mode IN ('ask','auto'));
RESET ROLE;
