-- DAT-177 / T5: hybrid search. pgvector column vector with HNSW index (versioned: _v1 = vector(384), cosine, space = digest of the embedding model)
-- and lexical column (tsvector) with GIN. Embeddings of different models never mix: every query filters `embedding_space`; a new model
-- (other dimension or other digest) gains column and index _v2 in own migration, and reindexation keeps the index active until the exchange is validated.
-- The person's ACL is NOT here: the search returns only candidates (ids and position) and the application revalidates each before any exposure.
GRANT USAGE ON SCHEMA public TO datacube_app;
GRANT USAGE ON TYPE public.vector TO datacube_app;
SET LOCAL ROLE tess_owner;
ALTER TABLE tess.semantic_chunks
  ADD COLUMN embedding_space text,
  ADD COLUMN embedding public.vector(384),
  ADD COLUMN lexical tsvector GENERATED ALWAYS AS (to_tsvector('simple', coalesce(body->>'text', ''))) STORED;
CREATE INDEX semantic_chunks_embedding_hnsw_v1 ON tess.semantic_chunks USING hnsw (embedding public.vector_cosine_ops) WITH (m = 16, ef_construction = 64);
CREATE INDEX semantic_chunks_lexical_v1 ON tess.semantic_chunks USING gin (lexical);
CREATE INDEX semantic_chunks_target ON tess.semantic_chunks (tenant_id, workspace_id, index_id, generation);
RESET ROLE;
-- Copy of existing vectors to column pgvector (the old `vector real[]` stays as it is).
UPDATE tess.semantic_chunks c SET embedding = c.vector::public.vector(384), embedding_space = i.model_digest
  FROM tess.semantic_indexes i WHERE i.tenant_id = c.tenant_id AND i.workspace_id = c.workspace_id AND i.index_id = c.index_id AND c.embedding IS NULL;
