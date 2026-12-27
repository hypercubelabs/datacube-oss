-- DAT-248 (CAT-21, AIM-05): MCP server as a governed object of a schema (catalogo.schema.nome, "MCP service" of Unity Catalog), with owner
-- and permission (EXECUTE, READ METADATA, MANAGE) as skill and volume. Additive: the servers that already exist are lost (Location "Workspace",
-- as the old databricks endpoints) and are only managed by admin; nothing moves and no data changes. Rename schema takes the servers
-- by schema generation; delete schema requires force and shut down and removes the servers.
SET LOCAL ROLE tess_owner;

ALTER TABLE tess.mcp_servers
  ADD COLUMN catalog_name text,
  ADD COLUMN schema_name text,
  ADD COLUMN namespace_generation text,
  ADD COLUMN owner_subject_id text,
  ADD COLUMN owner_kind text CHECK (owner_kind IS NULL OR owner_kind IN ('human','service','group')),
  ADD COLUMN comment text CHECK (comment IS NULL OR char_length(comment) <= 1024),
  ADD COLUMN deleted_at timestamptz;

-- Full or none; with location, the name follows the rule of the objects of schema and the owner and obligatorio.
ALTER TABLE tess.mcp_servers ADD CONSTRAINT mcp_servers_location CHECK (
  (catalog_name IS NULL AND schema_name IS NULL AND namespace_generation IS NULL AND owner_subject_id IS NULL AND owner_kind IS NULL)
  OR (catalog_name IS NOT NULL AND schema_name IS NOT NULL AND namespace_generation IS NOT NULL AND owner_subject_id IS NOT NULL AND owner_kind IS NOT NULL
      AND name ~ '^[a-z0-9][a-z0-9_-]{0,62}$'));
-- Unique name in schema among living servers.
CREATE UNIQUE INDEX mcp_servers_live_name ON tess.mcp_servers (tenant_id, workspace_id, catalog_name, schema_name, name) WHERE catalog_name IS NOT NULL AND deleted_at IS NULL;

RESET ROLE;
