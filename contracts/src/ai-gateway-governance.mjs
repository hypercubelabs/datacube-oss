// AI Gateway > model page and menu Government (DAT-248, AIM-09 and AIM-04): Time series model activity (calls, errors, tokens, latency)
// with the agents who called it, and the list of gateway invocation traits. Everything comes from the router ledger (tess.invocations),
// filtered by ACL of each receipt; no prompt or reply comes out here.
import { arr, bool, decimal, en, id, int, nullable, obj, ref, str, time } from './common.mjs';
const count = int(0, 9007199254740991);
const modelRef = { tenantId: 'tenant', workspaceId: 'workspace', kind: 'model', id: 'example-model', version: 'v1' };
const agentRef = { tenantId: 'tenant', workspaceId: 'workspace', kind: 'agent', id: 'example-agent', version: 'v1' };
export const schemas = {
  GatewayActivityPoint: obj({ start: time, calls: count, errors: count, inputTokens: count, outputTokens: count, latencyMillisAvg: nullable(count), latencyMillisP95: nullable(count) }),
  GatewayCaller: obj({ agent: ref('ResourceRef'), calls: count, lastCalledAt: time }),
  GatewayActivity: obj({ period: en('24h', '7d', '30d'), since: time, through: time, bucketSeconds: int(60, 2592000), points: arr(ref('GatewayActivityPoint'), 0, 200), calls: count, errors: count, inputTokens: nullable(count), outputTokens: nullable(count), costUsd: nullable(decimal), unmeasuredCalls: count, callers: arr(ref('GatewayCaller'), 0, 50), partial: bool }),
  GatewayInvocationSummary: obj({ id, createdAt: time, model: ref('ResourceRef'), agent: ref('ResourceRef'), requestedBy: id, mode: en('ask', 'explain', 'act'), state: en('accepted', 'running', 'succeeded', 'failed', 'canceled'), attempts: int(0, 100), latencyMillis: nullable(count), inputTokens: nullable(count), outputTokens: nullable(count), costUsd: nullable(decimal) }),
  GatewayInvocationPage: obj({ items: arr(ref('GatewayInvocationSummary'), 0, 100), partial: bool }),
  // AIM-06: Programming programs that use AI Gateway and the models that a person can use in each one.
  CodingAgentModel: obj({ id, name: str(256), contextTokens: int(1, 9007199254740991) }),
  CodingAgent: obj({ id: en('claude-code', 'codex'), models: arr(ref('CodingAgentModel'), 0, 256) }),
  CodingAgents: obj({ items: arr(ref('CodingAgent'), 0, 16) }),
};
const point = { start: '2026-11-01T00:00:00Z', calls: 2, errors: 1, inputTokens: 40, outputTokens: 12, latencyMillisAvg: 420, latencyMillisP95: 800 };
const summary = { id: 'invocation-1', createdAt: '2026-11-01T12:00:00Z', model: modelRef, agent: agentRef, requestedBy: 'owner', mode: 'ask', state: 'succeeded', attempts: 1, latencyMillis: 420, inputTokens: 20, outputTokens: 6, costUsd: '0.0001' };
const codingModel = { id: 'example-model', name: 'example-provider-model', contextTokens: 200000 };
export const examples = {
  GatewayActivityPoint: point,
  GatewayCaller: { agent: agentRef, calls: 2, lastCalledAt: '2026-11-01T12:00:00Z' },
  GatewayActivity: { period: '7d', since: '2026-10-25T12:00:00Z', through: '2026-11-01T12:00:00Z', bucketSeconds: 21600, points: [point], calls: 2, errors: 1, inputTokens: 40, outputTokens: 12, costUsd: '0.0002', unmeasuredCalls: 0, callers: [{ agent: agentRef, calls: 2, lastCalledAt: '2026-11-01T12:00:00Z' }], partial: false },
  GatewayInvocationSummary: summary,
  GatewayInvocationPage: { items: [summary], partial: false },
  CodingAgentModel: codingModel,
  CodingAgent: { id: 'claude-code', models: [codingModel] },
  CodingAgents: { items: [{ id: 'claude-code', models: [codingModel] }, { id: 'codex', models: [] }] },
};
export const rejected = [
  ...Object.keys(schemas).map(schema => ({ name: schema + ' recusa objeto vazio', schema, data: {} })),
  { name: 'GatewayInvocationSummary recusa prompt', schema: 'GatewayInvocationSummary', data: { ...summary, prompt: 'never' } },
  { name: 'GatewayActivity recusa período livre', schema: 'GatewayActivity', data: { ...examples.GatewayActivity, period: '1y' } },
];
export const endpoints = [
  ['get', '/v1/ai-gateway/models/{id}/activity', 'tess', 'GatewayActivity'],
  ['get', '/v1/ai-gateway/invocations', 'tess', 'GatewayInvocationPage'],
  ['delete', '/v1/ai-gateway/models/{id}', 'tess', 'GatewayModelDetail'],
  ['get', '/v1/ai-gateway/coding-agents', 'tess', 'CodingAgents'],
  ['post', '/v1/ai-gateway/anthropic/v1/messages', 'tess', 'CodingAgents'],
  ['post', '/v1/ai-gateway/codex/v1/responses', 'tess', 'CodingAgents'],
];
/** Requests use the native client protocol. The contract specifies only what the AI Gateway guarantees. */
function nativeOperation(operation, api, notes) {
  operation.parameters = [{ name: 'X-Request-Id', in: 'header', required: false, schema: { type: 'string', minLength: 1, maxLength: 128 } }];
  operation.requestBody = { required: true, content: { 'application/json': { schema: { type: 'object', description: `${api} request body. Set \`model\` to the model ID in AI Gateway.`, required: ['model'], properties: { model: { type: 'string', minLength: 1, maxLength: 256 }, stream: { type: 'boolean' } } } } } };
  const failure = { description: `Error in ${api} format.`, content: { 'application/json': { schema: { type: 'object' } } } };
  operation.responses = {
    200: { description: `Provider response in ${api} format.`, content: { 'application/json': { schema: { type: 'object' } }, 'text/event-stream': { schema: { type: 'string' } } } },
    ...Object.fromEntries([400, 401, 403, 404, 413, 429, 503].map(status => [status, failure])),
  };
  operation.description = notes;
}
export function decorateOperation(method, path, operation) {
  if (path === '/v1/ai-gateway/coding-agents') operation.description = 'Lists supported coding clients and the models available to the current user in each one. Claude Code uses Anthropic provider models. Codex uses cloud models that support the Responses API.';
  const shared = ' Authenticate with a personal access token in the Authorization: Bearer header, as for other API calls. Model permissions, limits, guardrails, and endpoint fallback rules apply. Each call produces a receipt without request or response text. The request body is limited to 32 MiB. Repeating a request invokes the model again. During streaming, the server sends a heartbeat every 15 seconds. Errors after streaming starts use the native protocol error event.';
  if (path === '/v1/ai-gateway/anthropic/v1/messages') nativeOperation(operation, 'Messages API', 'Claude Code endpoint (ANTHROPIC_BASE_URL = <origin>/v1/ai-gateway/anthropic). Only Anthropic provider models are supported. Provider-hosted tools such as web search are rejected.' + shared);
  if (path === '/v1/ai-gateway/codex/v1/responses') nativeOperation(operation, 'Responses API', 'Codex endpoint (base_url = <origin>/v1/ai-gateway/codex/v1). Only cloud models supporting the Responses API are eligible. The gateway disables provider-side response storage (store: false) and removes provider-hosted tools from the request.' + shared);
  if (path === '/v1/ai-gateway/models/{id}/activity') {
    operation.description = 'Returns AI Gateway model activity by interval, including calls, errors, token counts, latency, and the agents that invoked the model. Includes only receipts the caller can read.';
    operation.parameters = [...(operation.parameters ?? []), { name: 'period', in: 'query', schema: { enum: ['24h', '7d', '30d'], default: '7d' } }];
  }
  if (method === 'delete' && path === '/v1/ai-gateway/models/{id}') {
    operation.description = 'Deletes the AI Gateway model and its policy (gateway.<id>). Requires permission to delete the model. Call history is preserved and the name cannot be reused.';
    for (const name of ['IdempotencyKey', 'IfMatch']) if (!operation.parameters.some(p => p.$ref === '#/components/parameters/' + name)) operation.parameters.push({ $ref: '#/components/parameters/' + name });
    operation.responses['204'] = { description: 'Model deleted. The response body is empty. Requires If-Match with the current version number and an Idempotency-Key. Replay also returns 204. If another policy (details: routing-policies) or agent (details: agents) references the model, the server returns 409. Missing, deleted, and inaccessible models return 404.' };
  }
  if (path === '/v1/ai-gateway/invocations') {
    operation.description = 'Returns AI Gateway invocation traces for receipts the caller can read. Traces include only metadata, timing, and usage. They contain no text.';
    operation.parameters = [...(operation.parameters ?? []),
      { name: 'model', in: 'query', schema: id, description: 'Filter by model.' },
      { name: 'agent', in: 'query', schema: id, description: 'Filter by agent.' },
      { name: 'state', in: 'query', schema: { enum: ['succeeded', 'failed', 'canceled', 'running', 'accepted'] } },
      { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 } }];
  }
}
