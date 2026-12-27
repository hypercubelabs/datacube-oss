-- tess/0109 created tess.forecast_runs without SET LOCAL ROLE tess_owner: the table remained from the migration runners (postgres),
-- outside the standard of ADR-20 (all schema table is tess_owner, NOLOGIN and NOBYPASSRLS). Migration applied does not change; this corrects the owner.
-- Policies, indices and GRANTs follow the table; RLS and FORCE RLS remain linked.
ALTER TABLE tess.forecast_runs OWNER TO tess_owner;
