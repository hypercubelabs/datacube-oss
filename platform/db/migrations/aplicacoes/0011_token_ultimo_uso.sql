-- R5D (ACC-09): Token's "Last used" report, as in Databricks. The server notes the last use of each token by the API in the
-- same script that already counts the quota per minute (aplicacoes.credentials.rate_window). New column only: existing
-- tokens run out of date until next use.
SET LOCAL ROLE aplicacoes_owner;
ALTER TABLE aplicacoes.credentials ADD COLUMN last_used_at timestamptz;
GRANT UPDATE(last_used_at) ON aplicacoes.credentials TO datacube_app;
RESET ROLE;
