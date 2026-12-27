-- SET-33 Auto-scope tokens, like in Databricks: the token of more than 30 days is born with full access, the server notes what it
-- uses (family and leitura/escrita) for 30 days and then reduces the scopes to what was used once. Only new columns: existing tokens
-- they stay as they are (zero autoscope_until). Without any use in observation, the token is left without scope (empty scopes).
SET LOCAL ROLE aplicacoes_owner;
ALTER TABLE aplicacoes.credentials
  ADD COLUMN autoscope_until timestamptz,
  ADD COLUMN autoscope_applied_at timestamptz,
  ADD COLUMN observed_scopes jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(observed_scopes) = 'array' AND jsonb_array_length(observed_scopes) <= 16),
  ADD CONSTRAINT credentials_autoscope_applied CHECK (autoscope_applied_at IS NULL OR autoscope_until IS NOT NULL);
ALTER TABLE aplicacoes.credentials DROP CONSTRAINT credentials_scopes_check;
ALTER TABLE aplicacoes.credentials ADD CONSTRAINT credentials_scopes_check
  CHECK (jsonb_typeof(scopes) = 'array' AND jsonb_array_length(scopes) BETWEEN 0 AND 8 AND (jsonb_array_length(scopes) > 0 OR autoscope_applied_at IS NOT NULL));
GRANT UPDATE(scopes, observed_scopes, autoscope_applied_at) ON aplicacoes.credentials TO datacube_app;
RESET ROLE;
