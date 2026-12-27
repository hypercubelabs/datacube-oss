-- DAT-248 / ADR-28 (slice 5a): Scan that proves an empty workspace reads all table with workspace_id for the application's role.
-- tess.vector_probes (proof of pgvector, 0044) did not give any reading to datacube_app; only key columns are required.
GRANT SELECT (tenant_id, workspace_id) ON tess.vector_probes TO datacube_app;
