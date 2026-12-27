-- DAT-248 (GOV-03): Discover pages with draft and publication, as in Databricks. The draft only appears for the owner and for those who
-- have Manage Discover. The pages that already exist are published. Additive: two new columns with default.
SET LOCAL ROLE dados_owner;

ALTER TABLE dados.discover_pages
  ADD COLUMN state text NOT NULL DEFAULT 'PUBLISHED' CHECK (state IN ('DRAFT', 'PUBLISHED')),
  ADD COLUMN published_at timestamptz;
UPDATE dados.discover_pages SET published_at = created_at WHERE state = 'PUBLISHED' AND published_at IS NULL;
CREATE INDEX discover_pages_owner_draft ON dados.discover_pages (tenant_id, workspace_id, created_by) WHERE state = 'DRAFT' AND deleted_at IS NULL;
RESET ROLE;
