-- DAT-248 (GOV-03 to GOV-07): Discover managed as in Databricks (Manage Discover). Domain = governed tag cured: the asset
-- enters the domain when it receives its tag (or domain tag with its name). Published sections of the page and knowledge pages
-- (chip Pages) are also here. Who writes: workspace administrator or who has Manage Discover (policy rule in the discover/page
-- feature). Addition: new tables, nothing existing changes.
SET LOCAL ROLE dados_owner;

CREATE TABLE dados.discover_domains (
  tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL, domain_id fundacao.identifier NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 255 AND name = btrim(name)),
  tag_key text NOT NULL CHECK (length(tag_key) BETWEEN 1 AND 256 AND tag_key = btrim(tag_key)),
  subtitle text NOT NULL DEFAULT '' CHECK (length(subtitle) <= 1000),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 30000),
  description_doc jsonb CHECK (description_doc IS NULL OR (jsonb_typeof(description_doc) = 'object' AND octet_length(description_doc::text) <= 2000000)),
  icon text NOT NULL DEFAULT '' CHECK (length(icon) <= 64),
  color text NOT NULL DEFAULT '' CHECK (length(color) <= 32),
  technical_contacts jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(technical_contacts) = 'array' AND jsonb_array_length(technical_contacts) <= 50),
  business_contacts jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(business_contacts) = 'array' AND jsonb_array_length(business_contacts) <= 50),
  created_by fundacao.identifier NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_by fundacao.identifier NOT NULL, updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  deleted_at timestamptz, revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  PRIMARY KEY (tenant_id, workspace_id, domain_id)
);
-- Unique name and tag among living domains; what is in Recycle Bin does not reserve anything (restoring with a name taken is 409).
CREATE UNIQUE INDEX discover_domains_live_name ON dados.discover_domains (tenant_id, workspace_id, lower(name)) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX discover_domains_live_tag ON dados.discover_domains (tenant_id, workspace_id, tag_key) WHERE deleted_at IS NULL;
ALTER TABLE dados.discover_domains ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.discover_domains FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.discover_domains USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE ON dados.discover_domains TO datacube_app;

-- Edit sections: draft and published (order and hidden sections). No line = product pattern.
CREATE TABLE dados.discover_settings (
  tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
  draft_sections jsonb NOT NULL CHECK (jsonb_typeof(draft_sections) = 'array' AND jsonb_array_length(draft_sections) BETWEEN 1 AND 6),
  published_sections jsonb NOT NULL CHECK (jsonb_typeof(published_sections) = 'array' AND jsonb_array_length(published_sections) BETWEEN 1 AND 6),
  revision integer NOT NULL CHECK (revision > 0), updated_by fundacao.identifier NOT NULL, updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id)
);
ALTER TABLE dados.discover_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.discover_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.discover_settings USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE ON dados.discover_settings TO datacube_app;

-- Knowledge pages (KNOWLEDGE_PAGE) have a title, subtitle, rich text and an optional domain.
CREATE TABLE dados.discover_pages (
  tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL, page_id fundacao.identifier NOT NULL,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 255 AND title = btrim(title)),
  subtitle text NOT NULL DEFAULT '' CHECK (length(subtitle) <= 1000),
  content text NOT NULL DEFAULT '' CHECK (length(content) <= 30000),
  content_doc jsonb CHECK (content_doc IS NULL OR (jsonb_typeof(content_doc) = 'object' AND octet_length(content_doc::text) <= 2000000)),
  domain_id fundacao.identifier,
  created_by fundacao.identifier NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_by fundacao.identifier NOT NULL, updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  deleted_at timestamptz, revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  PRIMARY KEY (tenant_id, workspace_id, page_id)
);
CREATE INDEX discover_pages_domain ON dados.discover_pages (tenant_id, workspace_id, domain_id) WHERE deleted_at IS NULL;
ALTER TABLE dados.discover_pages ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.discover_pages FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.discover_pages USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE ON dados.discover_pages TO datacube_app;
RESET ROLE;
