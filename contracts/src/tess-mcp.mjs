import { obj, ref, str, id, arr, int, en, nullable, bool, time, digest } from './common.mjs';
// DAT-206 T4.5a: remote MCP servers governed (cadastrum, undiscovered discovery, tool review, calls with receipt).
// Secret never appears: credential only enters (write-only) and the answer says only if there is credential.
const states = ['proposed', 'executing', 'succeeded', 'failed', 'cancelled', 'rejected', 'effect_uncertain', 'reconciled_applied', 'reconciled_not_applied'];
const review = obj({ description: str(300), risk: en('low', 'medium', 'high'), mode: en('read', 'write'), approvalRequired: bool, classification: en('public', 'internal', 'restricted') });
// DAT-248 (CAT-21, AIM-05): schema site (catalogo.schema.nome). Old server runs out of location (Location Workspace).
const catalogName = { type: 'string', pattern: '^[a-z0-9][a-z0-9_]{0,62}$' };
const serviceName = { type: 'string', pattern: '^[a-z0-9][a-z0-9_-]{0,62}$' };
const locationFields = { catalog: nullable(catalogName), schema: nullable(catalogName), fullName: nullable(str(191)), ownerSubjectId: nullable(str(256)), comment: nullable(str(1024)), canExecute: bool, canManage: bool };
const serverFields = {
  ...locationFields,
  serverId: id, name: str(120), url: str(2048), authKind: en('none', 'service_credential', 'person_oauth'), egressDomains: arr(str(260), 1, 16), state: en('active', 'disabled'),
  lastSyncAt: nullable(time), lastSyncStatus: en('never', 'ok', 'error'), lastSyncError: nullable(str(64)), credentialConfigured: bool,
  tools: obj({ total: int(0), pendingReview: int(0), reviewed: int(0), enabled: int(0), schemaChanged: int(0) }), version: int(1), updatedBy: str(256), updatedAt: time,
};
export const tessMcp = {
  TessMcpServerRequest: obj({ name: str(120), url: str(2048), authKind: en('none', 'service_credential', 'person_oauth'), egressDomains: arr(str(260), 1, 16), credential: str(4096), catalog: catalogName, schema: catalogName, comment: str(1024) }, ['credential', 'catalog', 'schema', 'comment']),
  TessMcpCredentialRequest: obj({ credential: str(4096) }),
  TessMcpServerStateRequest: obj({ state: en('active', 'disabled') }),
  TessMcpServer: obj(serverFields),
  TessMcpServerList: obj({ items: arr(ref('TessMcpServer'), 0, 100), canRegister: bool }),
  // Schema Services tab: read-only list, without own table; for now only MCP servers (the other types of service depend on the router).
  ServiceItem: obj({ type: en('mcp_service'), id: id, catalog: catalogName, schema: catalogName, name: serviceName, fullName: str(191), ownerSubjectId: str(256), comment: nullable(str(1024)), state: en('active', 'disabled'), createdAt: time, updatedAt: time, canExecute: bool, canManage: bool }),
  ServicePage: obj({ items: arr(ref('ServiceItem'), 0, 200) }),
  // `description` and `inputSchema` are from the external server: given without authority, shown only to admin in the review.
  TessMcpTool: obj({
    name: str(128), capabilityId: id, version: int(1), schemaDigest: digest, description: { type: 'string', maxLength: 4000 }, inputSchema: { type: 'object' },
    state: en('pending_review', 'reviewed', 'schema_changed', 'removed'), enabled: bool, review: nullable(review), reviewedDigest: nullable(digest), reviewedBy: nullable(str(256)), reviewedAt: nullable(time), changedAt: time,
  }),
  TessMcpServerDetail: obj({ ...serverFields, toolList: arr(ref('TessMcpTool'), 0, 200) }),
  TessMcpToolReviewRequest: obj({ digest, description: str(300), risk: en('low', 'medium', 'high'), mode: en('read', 'write'), approvalRequired: bool, classification: en('public', 'internal', 'restricted'), enabled: bool }),
  TessMcpToolEnabledRequest: obj({ enabled: bool }),
  TessMcpConnection: obj({ serverId: id, connected: bool }),
  TessMcpCall: obj({
    callId: id, serverId: id, tool: str(128), capabilityId: id, mode: en('read', 'write'), state: en(...states), schemaDigest: digest, inputDigest: str(100), failureCode: nullable(str(64)),
    receipt: nullable({ type: 'object', additionalProperties: true }), requiresApproval: bool, createdAt: time, finishedAt: nullable(time),
  }),
  TessMcpCallList: obj({ items: arr(ref('TessMcpCall'), 0, 50) }),
  TessMcpCallDecisionRequest: obj({}),
  TessMcpReconcileRequest: obj({ outcome: en('applied', 'not_applied') }),
};
const problem = { $ref: '#/components/responses/Problem' };
const done = (name, code = '200') => ({ [code]: { description: 'Result of the governed MCP server; no secret.', content: { 'application/json': { schema: { $ref: './datacube.schema.json#/$defs/' + name } } } }, 400: problem, 401: problem, 403: problem, 404: problem, 409: problem, 422: problem, 429: problem, 503: problem });
const callSummary = { approve: 'Approv human: only then does writing go to the server', reject: 'Rejects the writing proposal', cancel: 'Cancel the proposal or abort the call in flight' };
export function tessMcpPaths(paths) {
  const auth = [{ sessionBearer: [] }], key = { $ref: '#/components/parameters/IdempotencyKey' }, rid = { $ref: '#/components/parameters/RequestId' };
  const sid = { name: 'id', in: 'path', required: true, schema: id }, tool = { name: 'tool', in: 'path', required: true, schema: { type: 'string', minLength: 1, maxLength: 128, pattern: '^[A-Za-z0-9_.-]+$' } };
  const body = name => ({ required: true, content: { 'application/json': { schema: { $ref: './datacube.schema.json#/$defs/' + name } } } });
  const op = (operationId, summary, parameters, responses, requestBody) => ({ operationId, summary, tags: ['tess'], 'x-owner': 'tess', 'x-implementation-status': 'implemented', security: auth, parameters: [rid, ...parameters], responses, ...(requestBody ? { requestBody } : {}) });
  paths['/v1/tess/mcp-servers'] = {
    get: op('get_v1_tess_mcp_servers', 'MCP servers that the person can see (admin: all; the others: schema with READ METADATA, EXECUTE, MANAGE or owner)', [], done('TessMcpServerList')),
    post: op('post_v1_tess_mcp_servers', 'Register a remote MCP server (admin); with catalog and schema is born as a governed object of schema, with the person as an owner', [key], done('TessMcpServer', '201'), body('TessMcpServerRequest')),
  };
  paths['/v1/services'] = { get: op('get_v1_services', 'Services of a schema that the person can see (MCP servers governed: USE CATALOG, USE SCHEMA and READ METADATA, EXECUTE, MANAGE or owner)', [{ name: 'catalog', in: 'query', required: true, schema: catalogName }, { name: 'schema', in: 'query', required: true, schema: catalogName }, { name: 'type', in: 'query', schema: { type: 'string', enum: ['mcp_service'] } }, { name: 'q', in: 'query', schema: str(128) }], done('ServicePage')) };
  paths['/v1/tess/mcp-servers/{id}'] = {
    get: op('get_v1_tess_mcp_servers_id', 'MCP server; discovered tools only appear with MANAGE (who does not read the server gets 404)', [sid], done('TessMcpServerDetail')),
    delete: op('delete_v1_tess_mcp_servers_id', 'Deletes the MCP server (admin, owner or MANAGE): disappear from lists, turn off tools; old calls stay as receipt', [sid], { 204: { description: 'Apagado.' }, 400: problem, 401: problem, 403: problem, 404: problem, 429: problem, 503: problem }),
  };
  paths['/v1/tess/mcp-servers/{id}/state'] = { put: op('put_v1_tess_mcp_servers_id_state', 'Connect or turn off the server (admin, owner or MANAGE)', [sid], done('TessMcpServerDetail'), body('TessMcpServerStateRequest')) };
  paths['/v1/tess/mcp-servers/{id}/credential'] = { put: op('put_v1_tess_mcp_servers_id_credential', 'Exchange the service pass in the safe (admin; write-only)', [sid], done('TessMcpServerDetail'), body('TessMcpCredentialRequest')) };
  paths['/v1/tess/mcp-servers/{id}/sync'] = { post: op('post_v1_tess_mcp_servers_id_sync', 'Find the server tools; go in disabled (admin)', [sid, key], done('TessMcpServerDetail'), body('TessMcpCallDecisionRequest')) };
  paths['/v1/tess/mcp-servers/{id}/tools/{tool}/review'] = { put: op('put_v1_tess_mcp_servers_id_tools_tool_review', 'Tool revision in the current digest; optionally alloy (admin)', [sid, tool], done('TessMcpTool'), body('TessMcpToolReviewRequest')) };
  paths['/v1/tess/mcp-servers/{id}/tools/{tool}/enabled'] = { put: op('put_v1_tess_mcp_servers_id_tools_tool_enabled', 'Connect or turn off a tool already reviewed (admin)', [sid, tool], done('TessMcpTool'), body('TessMcpToolEnabledRequest')) };
  paths['/v1/tess/mcp-servers/{id}/connection'] = {
    put: op('put_v1_tess_mcp_servers_id_connection', 'The person connects the token itself to a server per person (write-only)', [sid], done('TessMcpConnection'), body('TessMcpCredentialRequest')),
    delete: op('delete_v1_tess_mcp_servers_id_connection', 'Person disconnects token itself', [sid], done('TessMcpConnection')),
  };
  paths['/v1/tess/mcp-calls'] = { get: op('get_v1_tess_mcp_calls', 'Calls MCP of the person himself', [{ name: 'state', in: 'query', schema: { type: 'string', enum: states } }], done('TessMcpCallList')) };
  paths['/v1/tess/mcp-calls/{id}'] = { get: op('get_v1_tess_mcp_calls_id', 'Receipt of a MCP call', [sid], done('TessMcpCall')) };
  for (const action of ['approve', 'reject', 'cancel']) paths[`/v1/tess/mcp-calls/{id}/${action}`] = { post: op(`post_v1_tess_mcp_calls_id_${action}`, callSummary[action], [sid, key], done('TessMcpCall'), body('TessMcpCallDecisionRequest')) };
  paths['/v1/tess/mcp-calls/{id}/reconcile'] = { post: op('post_v1_tess_mcp_calls_id_reconcile', 'Confirms the outcome of a effect_uncertain call', [sid, key], done('TessMcpCall'), body('TessMcpReconcileRequest')) };
}
