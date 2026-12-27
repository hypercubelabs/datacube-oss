-- fundacao/0004: Derived search index (DAT-30).
-- The index is DERIVADO: you can delay or advance the source and never decide to access. Who consults gives each
-- query the current rules (fundacao.effective_policies) and the exclusion ledger; an obsolete
-- line here does not appear or is told for those who have lost access. Concept owners record (upsert/remove)
-- with source_revision monotonic; an old review never overwrites a newer one.

SET LOCAL ROLE fundacao_owner;

CREATE TABLE fundacao.search_index (
  tenant_id        fundacao.identifier NOT NULL,
  workspace_id     fundacao.identifier NOT NULL,
  resource_kind    fundacao.identifier NOT NULL,
  resource_id      fundacao.identifier NOT NULL,
  resource_version fundacao.identifier NOT NULL,
  title            text NOT NULL CHECK (length(title) BETWEEN 1 AND 256),
  snippet          text NOT NULL CHECK (length(snippet) BETWEEN 1 AND 300),
  source_revision  bigint NOT NULL CHECK (source_revision >= 0),
  indexed_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  search_vector    tsvector GENERATED ALWAYS AS (to_tsvector('simple'::regconfig, title || ' ' || snippet)) STORED,
  PRIMARY KEY (tenant_id, workspace_id, resource_kind, resource_id)
);

CREATE INDEX search_index_vector ON fundacao.search_index USING gin (search_vector);

ALTER TABLE fundacao.search_index ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.search_index FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fundacao.search_index
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

GRANT SELECT, INSERT, DELETE ON fundacao.search_index TO datacube_app;
GRANT UPDATE (resource_version, title, snippet, source_revision, indexed_at) ON fundacao.search_index TO datacube_app;

RESET ROLE;
