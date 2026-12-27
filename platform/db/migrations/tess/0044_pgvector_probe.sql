-- DAT-198 / T5 Part 1: Infrastructure only and persistence proof.
-- 0043 reserved for DAT-196. No memory or search of Tess is changed.
CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;

-- Public schema is closed in the Foundation; grant only the necessary access to the type.
GRANT USAGE ON SCHEMA public TO tess_owner;
GRANT USAGE ON TYPE public.vector TO tess_owner;
SET LOCAL ROLE tess_owner;

CREATE TABLE tess.vector_probes (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  probe_id fundacao.identifier NOT NULL,
  label text NOT NULL CHECK (length(label) BETWEEN 1 AND 100),
  embedding public.vector(3) NOT NULL,
  PRIMARY KEY (tenant_id, workspace_id, probe_id)
);
CREATE INDEX vector_probes_embedding_hnsw ON tess.vector_probes
  USING hnsw (embedding public.vector_l2_ops);
ALTER TABLE tess.vector_probes ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.vector_probes FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.vector_probes
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
-- No product port and no privileges for datacube_app: the proof uses the migrator
-- to sow and tess_owner to check the isolation, including from the table owner.
COMMENT ON TABLE tess.vector_probes IS 'DAT-198: prova operacional de pgvector e backup/restore; não é memória nem índice da Tess.';
RESET ROLE;
