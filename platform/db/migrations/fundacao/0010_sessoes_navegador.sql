-- DAT-55: Authenticated browser sessions survive the reboot/update of the API. Only the hash SHA-256 of the cookie identifier stays
-- in the database; the validity never goes beyond id_token and each request is still revalidated (repeal, invalid_before, recovery).
SET LOCAL ROLE fundacao_owner;
CREATE TABLE fundacao.browser_sessions (
  tenant_id fundacao.identifier NOT NULL,
  session_hash text NOT NULL CHECK (session_hash ~ '^[a-f0-9]{64}$'),
  csrf text NOT NULL CHECK (length(csrf) = 43),
  bearer text NOT NULL,
  token jsonb NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, session_hash)
);
ALTER TABLE fundacao.browser_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.browser_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fundacao.browser_sessions
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON fundacao.browser_sessions TO datacube_app;
RESET ROLE;
