-- DAT-248 (CMP-05, slice 4): Date Lakebase project reading API (REST in PostgREST style). Off by default; Whoever has Can
-- manage turns on and off by project. Additive: A new column with default.
SET LOCAL ROLE dados_owner;

ALTER TABLE dados.lakebase_projects
  ADD COLUMN data_api_enabled boolean NOT NULL DEFAULT false;
RESET ROLE;
