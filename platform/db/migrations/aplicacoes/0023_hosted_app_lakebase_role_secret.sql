-- Apps "Lakebase database" feature: reference (in the vault) of the App role password in the Project Postgres.
-- The API saves on binding and to each deploy/start; the dispatcher only reads the secret of that App. Null = no provided role.
SET LOCAL ROLE aplicacoes_owner;
ALTER TABLE aplicacoes.hosted_app_resources ADD COLUMN lakebase_role_secret jsonb;
RESET ROLE;
