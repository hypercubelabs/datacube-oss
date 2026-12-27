// Managed connectors (DAT-248, CON area; Slice drawing): Each connector is a declarative and versioned spectre, without code per connector.
// Slice 1 records and lists specs; slice 3 executes runtime rest in a generic runtime driven by spec (connectors/managed/rest_source.py), along
// the same path as Custom Connector (connector = managed:<id>). The answer never brings value of secrecy: the fields only tell which are secret.
import { arr, bool, en, id, int, nullable, obj, ref, str, time, uri } from './common.mjs';

export const managedModes = ['ingestion', 'federation', 'partner', 'usage'];
export const managedGroups = ['databricks', 'community', 'partner'];
export const managedRuntimes = ['custom', 'database-python', 'rest', 'oauth-rest', 'sharing'];
export const managedAuthKinds = ['none', 'basic', 'api_key', 'bearer', 'client_credentials', 'oauth_u2m', 'service_account_json', 'key_pair'];
export const managedOutputDomains = ['health', 'tabular', 'streaming', 'files', 'logs', 'usage'];
const fieldName = { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_.-]{0,63}$' };
const host = { type: 'string', pattern: '^(\\*\\.)?[a-z0-9][a-z0-9.-]{0,252}$' };
const every = en('continuous', '15m', 'hourly', 'daily', 'weekly');
const path = { type: 'string', pattern: "^/[A-Za-z0-9._~!$&'()*+,;=:@%/-]{0,255}$" };
const jsonPath = { type: 'string', pattern: '^[A-Za-z0-9_$-]+(\\.[A-Za-z0-9_$-]+){0,15}$' };
const columnName = { type: 'string', pattern: '^[A-Za-z_][A-Za-z0-9_]{0,127}$' };
const httpsUrl = { type: 'string', pattern: '^https://[^\\s?#@]{1,500}$' };

export const schemas = {
  ManagedConnectorField: obj({ name: fieldName, label: str(128), secret: bool, required: bool, pattern: nullable(str(256)) }),
  // Runtime rest (slice 3): api_key goes in header or query (apiKeyIn/apiKeyName, with optional prefix in value, e.g. "Token token=");
  // client_credentials swaps client_id/client_secret for token in tokenPath (even host). Field names are fixed by auth type.
  ManagedConnectorAuth: obj({
    kind: en(...managedAuthKinds), fields: arr(ref('ManagedConnectorField'), 0, 16),
    apiKeyIn: nullable(en('header', 'query')), apiKeyName: nullable(str(64)), apiKeyPrefix: nullable(str(32)), tokenPath: nullable(path),
    oauth: nullable(ref('ManagedConnectorOAuth')),
  }, ['apiKeyIn', 'apiKeyName', 'apiKeyPrefix', 'tokenPath', 'oauth']),
  // OAuth U2M (slice 4): the app (client id and secret) is admin by connection; the scopes and addresses of authorization, exchange and revocation come from
  // the spec, and their hosts must be in the egress domains of spec. revoke: how the provider revokes (form: POST token/client in form; json: POST JSON
  // with token_type_hint; basic_delete: DELETE at the address with {client_id} and Basic client_id:secret, like GitHub; none: only deletes here).
  ManagedConnectorOAuth: obj({
    authorizeUrl: httpsUrl, tokenUrl: httpsUrl, revokeUrl: nullable(httpsUrl), scopes: arr(str(200), 1, 32), scopeSeparator: en('space', 'comma'),
    authorizeParams: arr(ref('ManagedConnectorHeader'), 0, 8), tokenBody: en('form', 'json'), revoke: en('none', 'form', 'json', 'basic_delete'),
  }),
  // port: only with explicit statement; without it the runtime rest uses 443.
  ManagedConnectorEgress: obj({ kind: en('none', 'destination', 'domains'), domains: arr(host, 0, 16), port: int(1, 65535) }, ['port']),
  // Also used for fixed query parameters (objects query).
  ManagedConnectorHeader: obj({ name: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_.-]{0,63}$' }, value: str(256) }),
  // cursor/next_token: The next value comes from nextPath in the body; page/offset: Numerical stop with pageSize; link: Next URL in nextPath or in the Link header (nextPath null).
  ManagedConnectorPagination: obj({
    kind: en('none', 'cursor', 'page', 'offset', 'link', 'next_token'), param: nullable(str(64)), limitParam: nullable(str(64)),
    nextPath: nullable(jsonPath), pageSize: nullable(int(1, 1000)),
  }, ['nextPath', 'pageSize']),
  ManagedConnectorColumn: obj({ name: columnName, type: en('string', 'integer', 'boolean', 'date', 'timestamp'), nullable: bool, path: nullable(jsonPath) }),
  // itemsPath: where is the list in the body (null = the body is the list). cursorParam: query parameter that receives the last cursor (incremental on the server);
  // cursorStart: value sent in it in the first load when API requires it. query: fixed parameters, no secret.
  ManagedConnectorObject: obj({
    name: str(128), path: nullable(str(256)), method: en('GET', 'POST'), pagination: ref('ManagedConnectorPagination'), cursorField: nullable(str(128)),
    ingestionType: en('snapshot', 'append', 'cdc', 'cdc_with_deletes'), primaryKeys: arr(str(128), 0, 16),
    itemsPath: nullable(jsonPath), cursorParam: nullable(str(64)), cursorStart: nullable(str(64)), query: arr(ref('ManagedConnectorHeader'), 0, 8),
    columns: arr(ref('ManagedConnectorColumn'), 0, 200),
  }, ['itemsPath', 'cursorParam', 'cursorStart', 'query', 'columns']),
  ManagedConnectorSpec: obj({
    specVersion: int(1, 1), id, version: { type: 'string', pattern: '^[0-9]{1,4}\\.[0-9]{1,4}\\.[0-9]{1,4}$' }, connector: { type: 'string', pattern: '^managed:[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$' },
    title: str(128), vendor: str(128), group: en(...managedGroups), mode: en(...managedModes), runtime: en(...managedRuntimes),
    preset: nullable({ type: 'string', pattern: '^[a-z0-9-]{1,64}$' }),
    auth: ref('ManagedConnectorAuth'), egress: ref('ManagedConnectorEgress'), outputDomains: arr(en(...managedOutputDomains), 1, 6),
    objects: arr(ref('ManagedConnectorObject'), 0, 200), schedule: arr(every, 0, 5), docs: nullable({ type: 'string', pattern: '^https://[^\\s]{1,500}$' }),
    // baseUrl fixed (host in egress.domains) or null: the connection brings the base_url field, checked against the domains of spec. headers: fixed headers without secret.
    baseUrl: nullable(httpsUrl), headers: arr(ref('ManagedConnectorHeader'), 0, 8),
    // Unavailable (slice 8): the reason, in a sentence, for the current runtime not to run this connector (SOAP, GraphQL, bulk, SDK itself...). Only with runtime custom without preset and without objects.
    unavailable: nullable(str(240)),
  }, ['baseUrl', 'headers', 'unavailable']),
  ManagedConnectorEntry: obj({ spec: ref('ManagedConnectorSpec'), enabled: bool, reason: nullable(en('module_disabled', 'runtime_unavailable')) }),
  ManagedConnectorRegistry: obj({ enabled: bool, items: arr(ref('ManagedConnectorEntry'), 0, 200) }),
  // OAuth connection (slice 4). Client secret only enters (write-only); token never leaves. `missing` tells what is missing until the point of the credentials.
  ManagedOAuthAppRequest: obj({ clientId: str(512), clientSecret: str(512) }),
  ManagedOAuthStatus: obj({
    connection: ref('ResourceRef'), spec: id, state: en('unconfigured', 'configured', 'connected', 'expired', 'revoked'), clientId: nullable(str(512)), redirectUri: nullable(str(2048)),
    scopes: arr(str(200), 0, 32), grantedScopes: arr(str(200), 0, 32), account: nullable(str(256)), consentedBy: nullable(str(256)), connectedAt: nullable(time), accessExpiresAt: nullable(time),
    missing: arr(en('installation_origin', 'client_id', 'client_secret', 'consent'), 0, 4), updatedAt: nullable(time),
    // recall: what happened on the provider while disconnecting (failed = provider did not respond; token package is saved to repeat revocation). lastError: closed code.
    revocation: en('none', 'revoked', 'failed', 'unsupported'), lastError: nullable(en('remote_revoke_failed', 'refresh_refused', 'refresh_empty', 'no_refresh', 'app_changed')),
  }),
  ManagedOAuthStart: obj({ authorizationUrl: uri }),
  ManagedOAuthResult: obj({ connection: ref('ResourceRef'), connected: bool }),
};

const field = { name: 'base_url', label: 'Base URL', secret: false, required: true, pattern: null };
const spec = {
  specVersion: 1, id: 'community-fhir-r4', version: '1.0.0', connector: 'managed:community-fhir-r4', title: 'FHIR R4', vendor: 'HL7 FHIR',
  group: 'community', mode: 'ingestion', runtime: 'custom', preset: 'fhir-r4',
  auth: { kind: 'bearer', fields: [field, { name: 'bearer_token', label: 'Bearer token', secret: true, required: false, pattern: null }] },
  egress: { kind: 'destination', domains: [] }, outputDomains: ['health', 'tabular'], objects: [], schedule: ['hourly', 'daily'], docs: null,
};
const entry = { spec, enabled: true, reason: null };
const oauth = { authorizeUrl: 'https://accounts.example.com/o/oauth2/auth', tokenUrl: 'https://oauth2.example.com/token', revokeUrl: 'https://oauth2.example.com/revoke', scopes: ['openid', 'https://www.example.com/auth/drive.readonly'], scopeSeparator: 'space', authorizeParams: [{ name: 'access_type', value: 'offline' }], tokenBody: 'form', revoke: 'form' };
const connectionRef = { tenantId: 'tenant-a', workspaceId: 'ws-1', kind: 'custom-connection', id: 'connection-1', version: '1' };
const oauthStatus = { connection: connectionRef, spec: 'databricks-google-drive', state: 'configured', clientId: 'client-synthetic', redirectUri: 'https://datacube.example.invalid/v1/managed-connectors/oauth/callback', scopes: oauth.scopes, grantedScopes: [], account: null, consentedBy: null, connectedAt: null, accessExpiresAt: null, missing: ['consent'], updatedAt: '2026-11-10T12:00:00Z', revocation: 'none', lastError: null };
export const examples = {
  ManagedConnectorField: field,
  ManagedConnectorAuth: spec.auth,
  ManagedConnectorEgress: { kind: 'domains', domains: ['api.example.com', '*.example.com'] },
  ManagedConnectorHeader: { name: 'Accept', value: 'application/json' },
  ManagedConnectorPagination: { kind: 'cursor', param: 'cursor', limitParam: 'limit', nextPath: 'meta.next_cursor', pageSize: 100 },
  ManagedConnectorColumn: { name: 'created_at', type: 'timestamp', nullable: false, path: null },
  ManagedConnectorObject: { name: 'events', path: '/v1/events', method: 'GET', pagination: { kind: 'cursor', param: 'cursor', limitParam: 'limit', nextPath: 'meta.next_cursor', pageSize: 100 }, cursorField: 'created_at', ingestionType: 'append', primaryKeys: ['id'], itemsPath: 'data', cursorParam: null, columns: [{ name: 'id', type: 'integer', nullable: false, path: null }, { name: 'created_at', type: 'timestamp', nullable: false, path: null }] },
  ManagedConnectorSpec: spec,
  ManagedConnectorEntry: entry,
  ManagedConnectorRegistry: { enabled: true, items: [entry] },
  ManagedConnectorOAuth: oauth,
  ManagedOAuthAppRequest: { clientId: 'client-synthetic', clientSecret: 'client-secret-synthetic' },
  ManagedOAuthStatus: oauthStatus,
  ManagedOAuthStart: { authorizationUrl: 'https://accounts.example.com/o/oauth2/auth?response_type=code&client_id=client-synthetic' },
  ManagedOAuthResult: { connection: connectionRef, connected: true },
};
export const rejected = [
  ...Object.keys(schemas).map(schema => ({ name: schema + ' recusa objeto vazio', schema, data: {} })),
  ...Object.entries(examples).map(([schema, data]) => ({ name: schema + ': objeto fechado', schema, data: { ...data, unexpected: true } })),
  { name: 'ManagedConnectorSpec recusa modo desconhecido', schema: 'ManagedConnectorSpec', data: { ...spec, mode: 'streaming' } },
  { name: 'ManagedConnectorSpec recusa versão de formato futura', schema: 'ManagedConnectorSpec', data: { ...spec, specVersion: 2 } },
  { name: 'ManagedConnectorSpec recusa connector fora de managed:', schema: 'ManagedConnectorSpec', data: { ...spec, connector: 'custom:x' } },
  { name: 'ManagedConnectorSpec recusa domínio com caminho', schema: 'ManagedConnectorSpec', data: { ...spec, egress: { kind: 'domains', domains: ['api.example.com/x'] } } },
  { name: 'ManagedConnectorField recusa valor de segredo', schema: 'ManagedConnectorField', data: { ...field, value: 'credential-synthetic' } },
  { name: 'ManagedConnectorSpec recusa baseUrl sem https', schema: 'ManagedConnectorSpec', data: { ...spec, baseUrl: 'http://api.example.com' } },
  { name: 'ManagedConnectorSpec recusa baseUrl com credencial', schema: 'ManagedConnectorSpec', data: { ...spec, baseUrl: 'https://user:credential-synthetic@api.example.com' } },
  { name: 'ManagedConnectorPagination recusa tipo desconhecido', schema: 'ManagedConnectorPagination', data: { kind: 'scroll', param: 'x', limitParam: null } },
  { name: 'ManagedConnectorColumn recusa tipo fora da lista', schema: 'ManagedConnectorColumn', data: { name: 'x', type: 'json', nullable: true, path: null } },
  { name: 'ManagedConnectorColumn recusa caminho com colchetes', schema: 'ManagedConnectorColumn', data: { name: 'x', type: 'string', nullable: true, path: 'a[0].b' } },
  { name: 'ManagedConnectorOAuth recusa endereço sem https', schema: 'ManagedConnectorOAuth', data: { ...oauth, tokenUrl: 'http://oauth2.example.com/token' } },
  { name: 'ManagedConnectorOAuth recusa sem escopo', schema: 'ManagedConnectorOAuth', data: { ...oauth, scopes: [] } },
  { name: 'ManagedOAuthAppRequest recusa secret vazio', schema: 'ManagedOAuthAppRequest', data: { clientId: 'x', clientSecret: '' } },
  { name: 'ManagedOAuthStatus recusa valor de token', schema: 'ManagedOAuthStatus', data: { ...oauthStatus, accessToken: 'credential-synthetic' } },
  { name: 'ManagedOAuthStatus recusa estado desconhecido', schema: 'ManagedOAuthStatus', data: { ...oauthStatus, state: 'pending' } },
  { name: 'ManagedOAuthStatus recusa erro fora da lista fechada', schema: 'ManagedOAuthStatus', data: { ...oauthStatus, lastError: 'provider said: invalid_grant' } },
];
export const endpoints = [
  ['get', '/v1/managed-connectors', 'dados', 'ManagedConnectorRegistry'],
  ['post', '/v1/managed-connectors/{id}/prepare', 'dados', 'CustomConnector', 'ODataTestRequest'],
  // OAuth U2M connection (slice 4): admin app, start (GET, like work connectors), browser return (one only per installation) and disconnection.
  ['get', '/v1/custom-connections/{id}/oauth', 'dados', 'ManagedOAuthStatus'],
  ['put', '/v1/custom-connections/{id}/oauth/app', 'dados', 'ManagedOAuthStatus', 'ManagedOAuthAppRequest'],
  ['get', '/v1/custom-connections/{id}/oauth/start', 'dados', 'ManagedOAuthStart'],
  ['delete', '/v1/custom-connections/{id}/oauth', 'dados', 'ManagedOAuthResult'],
  ['get', '/v1/managed-connectors/oauth/callback', 'dados', 'ManagedOAuthResult'],
];
export function decorateOperation(method, path, operation) {
  if (path === '/v1/managed-connectors') {
    operation.description = 'Anyone with session: the declarative specs of managed connectors and if the module is connected to this installation (enabled). With the module turned off the list comes complete, each item with enabled=false and reaction=module_disabled; the screen shows the card disabled with the reason. Never brings secret value: fields only tell what are secret.';
    return;
  }
  if (path === '/v1/custom-connections/{id}/oauth' && method === 'get') operation.description = 'OAuth status of connection to a managed oauth-rest runtime connector: what is missing to the point of the credential (installation origin, client id, client secret, consent), the client id (not secret), the fixed installation redirect_uri and scopes. Never brings a client secret or token.';
  if (path === '/v1/custom-connections/{id}/oauth/app') operation.description = 'Workspace administrator only: save the OAuth app from the provider for this connection. The client secret will encrypt to the safe (write-only) and never return; swap the app over-repeats the already granted tokens.';
  if (path === '/v1/custom-connections/{id}/oauth/start') operation.description = 'Workspace administrator only: starts authoring code with PKCE (S256) and random state of single use, attached to the session and connection, valid for 10 minutes; returns the provider\'s authorization URL with spec scopes and fixed installation redirect_uri.';
  if (path === '/v1/custom-connections/{id}/oauth' && method === 'delete') {
    operation.description = 'Workspace administrator only: revokes the concession on the provider (when it offers), deletes the tokens from the safe and takes the token from the connection, which again exists stopped until the credential. The app (client id and secret) continues.';
    operation.responses['200'] = { ...operation.responses['204'], description: 'Disconnected; no token or secret.' };
    delete operation.responses['204'];
  }
  if (path === '/v1/managed-connectors/oauth/callback') {
    operation.description = 'Return of the provider (browser path, one per installation; does not enter API token). Checks the state (signature, validity, single use, same person and same connection) before any exchange; exchange code with PKCE, guard access and refresh token encrypted in the safe and redirect to the connection screen. Code refused by the provider responds to closed error oauth_exchange_failed, without provider body.';
    operation.parameters.push({ name: 'code', in: 'query', schema: { type: 'string', maxLength: 2048 } }, { name: 'state', in: 'query', schema: { type: 'string', maxLength: 512 } }, { name: 'error', in: 'query', schema: { type: 'string', maxLength: 200 } });
    operation.responses['302'] = { description: 'Browser (Accept: text/html): redirects to the connection screen with the result in the query (no token or code).', headers: { Location: { schema: { type: 'string' } } } };
  }
  if (path === '/v1/managed-connectors/{id}/prepare') {
    operation.description = 'Prepares the managed runtime rest or oauth-rest connector in workspace: registers (once) the internal definition of generic runtime driven by spec and returns it as CustomConnector. The connection is created in /v1/custom-connections with this connector: base_url (when the spec does not fix) and public fields in options, secret fields in secret; without the secret the connection exists stopped until the credential (the test answers 422 credential_missing). The destination is derived from spec (only HTTPS, only declared domains); the connection test fails with closed code (credential_rejected, egress_denied, provider_unreachable), never with provider text.';
  }
}
