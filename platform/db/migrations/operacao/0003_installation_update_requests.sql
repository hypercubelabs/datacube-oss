-- operacao/0003: Installation update requests (Settings › Advanced › Datacube, DAT-331; installation-update concept).
-- The administrator asks for the screen; the computer app displays the unique use ticket and then only updates it. Here is only the
-- hash of the ticket. The update progress NOT stays here: the API stops in the middle of it, so the app saves it to a computer file.
-- This migration runs like the migrating role (superuser), such as operacao/0001.

SET LOCAL ROLE operacao_owner;

CREATE TABLE operacao.installation_update_requests (
  tenant_id     fundacao.identifier NOT NULL,
  request_id    fundacao.identifier NOT NULL,
  workspace_id  fundacao.identifier NOT NULL,
  action        text NOT NULL CHECK (action IN ('check', 'update')),
  ticket_hash   text NOT NULL CHECK (ticket_hash ~ '^[a-f0-9]{64}$'),
  requested_by  fundacao.identifier NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at    timestamptz NOT NULL,
  claimed_at    timestamptz,
  PRIMARY KEY (tenant_id, request_id),
  UNIQUE (tenant_id, ticket_hash)
);

ALTER TABLE operacao.installation_update_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE operacao.installation_update_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON operacao.installation_update_requests
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

GRANT SELECT, INSERT, UPDATE, DELETE ON operacao.installation_update_requests TO datacube_app;

RESET ROLE;
