-- DAT-55: Workspace like in Databricks. Home wins the Drafts folder, Users wins Groups and deletes from Workspace turns Recycle Bin (restorable).
-- The trash uses the columns of the own asset (fundacao.assets continues to be owner): who deleted, from which root of the deleted tree the item is part and the instant (deleted_at).
-- Only the exclusion ledger (exppurg) makes the exclusion definitive: what has line in the ledger never returns.
SET LOCAL ROLE fundacao_owner;
ALTER TABLE fundacao.assets DROP CONSTRAINT assets_workspace_role_check;
ALTER TABLE fundacao.assets ADD CONSTRAINT assets_workspace_role_check CHECK (workspace_role IN ('root', 'users', 'shared', 'home', 'drafts', 'groups'));
DROP INDEX fundacao.workspace_system_folders;
CREATE UNIQUE INDEX workspace_system_folders ON fundacao.assets (tenant_id, workspace_id, workspace_role) WHERE workspace_role IN ('root', 'users', 'shared', 'groups');
-- A drafts by home.
CREATE UNIQUE INDEX workspace_home_drafts ON fundacao.assets (tenant_id, workspace_id, parent_id) WHERE workspace_role = 'drafts';
ALTER TABLE fundacao.assets ADD COLUMN deleted_by fundacao.identifier;
ALTER TABLE fundacao.assets ADD COLUMN trash_root_id fundacao.identifier;
ALTER TABLE fundacao.assets ADD CONSTRAINT assets_trash_coherent CHECK (trash_root_id IS NULL OR (deleted_at IS NOT NULL AND deleted_by IS NOT NULL));
CREATE INDEX assets_trash ON fundacao.assets (tenant_id, workspace_id, deleted_by, deleted_at DESC) WHERE trash_root_id IS NOT NULL;
GRANT UPDATE (deleted_by, trash_root_id) ON fundacao.assets TO datacube_app;
RESET ROLE;
