-- DAT-231 T4.5c: Gmail, Google Calendar and Google Drive have seen three separate connectors (each with Connect itself, scope itself, admin key itself and the very
-- status on screen); Slack, Microsoft 365 and Atlassian enter. Google's OAuth app continues one by workspace: the three configuration lines store the same reference in the vault.
-- Data from T4.5b (only simulated provider; no real account was connected): Google key turns three keys equal; Google's old connection turns Gmail's in "expired" state
-- with the reference of the token (the reconnectee, and the reconnection revokes the old token in the vault and, in Disconnect, in the provider).
SET LOCAL ROLE tess_owner;

-- 1. 0050 provider CHECKs only accept google and github.
ALTER TABLE tess.work_connector_settings DROP CONSTRAINT IF EXISTS work_connector_settings_provider_check;
ALTER TABLE tess.work_connections DROP CONSTRAINT IF EXISTS work_connections_provider_check;
ALTER TABLE tess.work_connection_flows DROP CONSTRAINT IF EXISTS work_connection_flows_provider_check;
ALTER TABLE tess.work_connection_events DROP CONSTRAINT IF EXISTS work_connection_events_provider_check;
ALTER TABLE tess.work_connector_reads DROP CONSTRAINT IF EXISTS work_connector_reads_provider_check;

RESET ROLE;
-- Data changes as the migration runners (tables have FORCE RLS and the owner does not see lines without tenant), as in other migrations that update data.

-- 2. admin key: Google line turns gmail, calendar and drive (even app, same safe reference, same ligado/desligado state).
INSERT INTO tess.work_connector_settings (tenant_id, workspace_id, provider, enabled, mode, client_id, client_secret_ref, state_key_ref, redirect_uri, version, updated_by, updated_at)
SELECT s.tenant_id, s.workspace_id, p.provider, s.enabled, s.mode, s.client_id, s.client_secret_ref, s.state_key_ref, s.redirect_uri, s.version, s.updated_by, s.updated_at
FROM tess.work_connector_settings s CROSS JOIN (VALUES ('gmail'), ('calendar'), ('drive')) AS p(provider)
WHERE s.provider = 'google'
ON CONFLICT (tenant_id, workspace_id, provider) DO NOTHING;
DELETE FROM tess.work_connector_settings WHERE provider = 'google';

-- 3. Person connection: Google's becomes Gmail's, "expired", keeping the reference of the token for reconnection to revoke it.
UPDATE tess.work_connections SET provider = 'gmail', state = 'expired', last_error = 'connector_split', updated_at = clock_timestamp()
WHERE provider = 'google' AND state = 'connected';
UPDATE tess.work_connections SET provider = 'gmail' WHERE provider = 'google' AND NOT EXISTS (
  SELECT 1 FROM tess.work_connections g WHERE g.tenant_id = work_connections.tenant_id AND g.workspace_id = work_connections.workspace_id AND g.subject_id = work_connections.subject_id AND g.provider = 'gmail');
DELETE FROM tess.work_connections WHERE provider = 'google';
DELETE FROM tess.work_connection_flows WHERE provider = 'google';

-- 4. History (livro-raz and readings) follows the connector that made the action.
UPDATE tess.work_connection_events SET provider = 'gmail' WHERE provider = 'google';
UPDATE tess.work_connector_reads SET provider = CASE WHEN capability_id LIKE 'calendar\_%' THEN 'calendar' WHEN capability_id LIKE 'drive\_%' THEN 'drive' ELSE 'gmail' END WHERE provider = 'google';

-- 5. New CHECKs, with the seven connectors.
SET LOCAL ROLE tess_owner;
ALTER TABLE tess.work_connector_settings ADD CONSTRAINT work_connector_settings_provider_check CHECK (provider IN ('gmail','calendar','drive','github','slack','microsoft','atlassian'));
ALTER TABLE tess.work_connections ADD CONSTRAINT work_connections_provider_check CHECK (provider IN ('gmail','calendar','drive','github','slack','microsoft','atlassian'));
ALTER TABLE tess.work_connection_flows ADD CONSTRAINT work_connection_flows_provider_check CHECK (provider IN ('gmail','calendar','drive','github','slack','microsoft','atlassian'));
ALTER TABLE tess.work_connection_events ADD CONSTRAINT work_connection_events_provider_check CHECK (provider IN ('gmail','calendar','drive','github','slack','microsoft','atlassian'));
ALTER TABLE tess.work_connector_reads ADD CONSTRAINT work_connector_reads_provider_check CHECK (provider IN ('gmail','calendar','drive','github','slack','microsoft','atlassian'));
RESET ROLE;
