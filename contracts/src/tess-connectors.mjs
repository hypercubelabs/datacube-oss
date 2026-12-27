import { obj, ref, str, arr, int, en, nullable, bool, time, uri } from './common.mjs';
// DAT-207 T4.5b: Readable work connectors (Gmail, Calendar and Drive separate; GitHub; Slack; Microsoft 365; Atlassian). OAuth per person; the token stays in the safe (secretRef) and never appears.
// `clientSecret` only enters (write-only). The screen reads the actual state from here; the return of the provider (callback) is a redirect from the browser (who requests JSON gets the result in TessConnection).
const connectorIds = ['gmail', 'calendar', 'drive', 'github', 'slack', 'microsoft', 'atlassian'];
const readable = connectorIds;
const appIds = ['google', 'github', 'slack', 'microsoft', 'atlassian'];
export const tessConnectors = {
  TessConnectorService: obj({ connectorId: en(...connectorIds), service: str(60), status: en('off', 'available', 'connected', 'expired', 'blocked'), account: nullable(str(256)), connectedAt: nullable(time) }),
  TessConnectorList: obj({ items: arr(ref('TessConnectorService'), 0, 20) }),
  TessConnectorStart: obj({ authorizationUrl: uri }),
  TessConnection: obj({ connectorId: en(...readable), connected: bool }),
  TessConnectorSetting: obj({
    connectorId: en(...readable), appId: en(...appIds), title: str(60), enabled: bool, mode: en('read'), appConfigured: bool, clientId: nullable(str(512)), redirectUri: nullable(str(2048)), suggestedRedirectUri: str(2048),
    scopes: arr(str(200), 0, 16), domains: arr(str(260), 0, 16), version: int(0), updatedBy: nullable(str(256)), updatedAt: nullable(time),
    appLocked: bool, appLockOrigin: nullable(en('env')), appLockSince: nullable(time),
  }),
  TessConnectorSettingList: obj({ items: arr(ref('TessConnectorSetting'), 0, 20) }),
  TessConnectorAppRequest: obj({ clientId: str(512), clientSecret: str(512), redirectUri: str(2048) }),
  TessConnectorEnabledRequest: obj({ enabled: bool }),
};
const problem = { $ref: '#/components/responses/Problem' };
const done = (name, code = '200') => ({ [code]: { description: 'Work connector; no token or secret.', content: { 'application/json': { schema: { $ref: './datacube.schema.json#/$defs/' + name } } } }, 400: problem, 401: problem, 403: problem, 404: problem, 409: problem, 422: problem, 429: problem, 503: problem });
export function tessConnectorPaths(paths) {
  const auth = [{ sessionBearer: [] }], rid = { $ref: '#/components/parameters/RequestId' };
  const provider = { name: 'provider', in: 'path', required: true, schema: en(...readable) };
  const body = name => ({ required: true, content: { 'application/json': { schema: { $ref: './datacube.schema.json#/$defs/' + name } } } });
  const op = (operationId, summary, parameters, responses, requestBody) => ({ operationId, summary, tags: ['tess'], 'x-owner': 'tess', 'x-implementation-status': 'implemented', security: auth, parameters: [rid, ...parameters], responses, ...(requestBody ? { requestBody } : {}) });
  paths['/v1/tess/connectors'] = { get: op('get_v1_tess_connectors', 'List work connectors and their current status for the user (available, connected account, expired, or blocked)', [], done('TessConnectorList')) };
  paths['/v1/tess/connector-settings'] = { get: op('get_v1_tess_connector_settings', 'Read connector enablement and OAuth app settings without secrets (admin only)', [], done('TessConnectorSettingList')) };
  paths['/v1/tess/connector-settings/{provider}/app'] = { put: op('put_v1_tess_connector_settings_provider_app', 'Save the OAuth app and store the write-only client secret in the vault (admin only)', [provider], done('TessConnectorSetting'), body('TessConnectorAppRequest')) };
  paths['/v1/tess/connector-settings/{provider}/enabled'] = { put: op('put_v1_tess_connector_settings_provider_enabled', 'Enable or disable the read-only connector in this workspace (admin only)', [provider], done('TessConnectorSetting'), body('TessConnectorEnabledRequest')) };
  paths['/v1/work-connections/{provider}/start'] = { get: op('get_v1_work_connections_provider_start', 'Start OAuth with PKCE and a signed 10-minute state and return the provider URL', [provider], done('TessConnectorStart')) };
  paths['/v1/work-connections/{provider}/callback'] = {
    get: op('get_v1_work_connections_provider_callback', 'Validate the OAuth state, exchange the authorization code, store the token in the vault, and redirect to Customizations > Connectors',
      [provider, { name: 'code', in: 'query', schema: { type: 'string', maxLength: 2048 } }, { name: 'state', in: 'query', schema: { type: 'string', maxLength: 512 } }, { name: 'error', in: 'query', schema: { type: 'string', maxLength: 200 } }],
      { ...done('TessConnection'), 302: { description: 'Browser (Accept: text/html): redirects to the connector screen with the result.', headers: { Location: { schema: { type: 'string' } } } } }),
  };
  paths['/v1/work-connections/{provider}'] = { delete: op('delete_v1_work_connections_provider', 'Disconnect the account, revoke access at the provider, remove the secret from the vault, and record the revocation in the ledger', [provider], done('TessConnection')) };
}
