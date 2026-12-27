// Use of IA (DAT-248, CON-12, slice 2): AI Gateway of Datacube itself records each call in tess.invocations (only usage metadata, never prompt, response or
// key) and exposes it as a system.ai.gateway_usage system table. The "Anthropic/OpenAI" card uses to guard the encrypted provider's Admin API key; the call to
// provider depends on the REST runtime (slice 3), then the test returns a closed credential code.
import { arr, bool, decimal, en, id, int, nullable, obj, ref, str, time } from './common.mjs';

export const aiUsageProviders = ['anthropic', 'openai'];
export const aiUsageTestCodes = ['credential_missing', 'credential_unverified', 'credential_rejected'];
const colType = en('string', 'long', 'decimal', 'timestamp', 'boolean');
const status = en('accepted', 'running', 'succeeded', 'failed', 'canceled');

export const schemas = {
  SystemTableColumn: obj({ name: str(64), type: colType, comment: str(256) }),
  SystemTable: obj({ catalog: str(64), schema: str(64), name: str(64), comment: str(512), columns: arr(ref('SystemTableColumn'), 1, 32), readable: bool }),
  SystemTableList: obj({ items: arr(ref('SystemTable'), 0, 50) }),
  AiGatewayUsageRow: obj({
    workspaceId: id, endpointName: str(128), provider: str(128), model: str(128), inputTokens: nullable(int()), outputTokens: nullable(int()),
    requests: int(1, 1), eventTime: time, status, requesterId: id, costUsd: nullable(decimal),
  }),
  AiGatewayUsagePage: obj({ items: arr(ref('AiGatewayUsageRow'), 0, 1000), truncated: bool }),
  AiUsageConnectionRequest: obj({ provider: en(...aiUsageProviders), name: str(128), adminApiKey: str(4096) }),
  AiUsageConnection: obj({ id, provider: en(...aiUsageProviders), name: str(128), secretNames: arr(str(64), 0, 4), createdAt: time }),
  AiUsageConnectionPage: obj({ items: arr(ref('AiUsageConnection'), 0, 100) }),
  AiUsageConnectionTest: obj({ connectionId: id, state: en('failed'), code: en(...aiUsageTestCodes), availableSource: str(128) }),
};

const at = '2026-11-10T12:00:00Z';
const column = { name: 'model', type: 'string', comment: 'Model id' };
const table = { catalog: 'system', schema: 'ai', name: 'gateway_usage', comment: 'AI Gateway usage', columns: [column], readable: true };
const row = { workspaceId: 'ws-1', endpointName: 'gateway-model', provider: 'provider-1', model: 'model-1', inputTokens: 10, outputTokens: 5, requests: 1, eventTime: at, status: 'succeeded', requesterId: 'ana', costUsd: '0.0001' };
const connection = { id: 'conn-1', provider: 'anthropic', name: 'Anthropic org', secretNames: ['admin_api_key'], createdAt: at };
export const examples = {
  SystemTableColumn: column, SystemTable: table, SystemTableList: { items: [table] }, AiGatewayUsageRow: row, AiGatewayUsagePage: { items: [row], truncated: false },
  AiUsageConnectionRequest: { provider: 'anthropic', name: 'Anthropic org', adminApiKey: 'credential-synthetic' }, AiUsageConnection: connection,
  AiUsageConnectionPage: { items: [connection] }, AiUsageConnectionTest: { connectionId: 'conn-1', state: 'failed', code: 'credential_unverified', availableSource: 'system.ai.gateway_usage' },
};
export const rejected = [
  ...Object.entries(examples).map(([schema, data]) => ({ name: schema + ': objeto fechado', schema, data: { ...data, unexpected: true } })),
  { name: 'AiUsageConnectionRequest recusa provedor desconhecido', schema: 'AiUsageConnectionRequest', data: { ...examples.AiUsageConnectionRequest, provider: 'other' } },
  { name: 'AiGatewayUsageRow recusa prompt', schema: 'AiGatewayUsageRow', data: { ...row, prompt: 'x' } },
  { name: 'AiUsageConnection recusa chave', schema: 'AiUsageConnection', data: { ...connection, adminApiKey: 'credential-synthetic' } },
  { name: 'AiUsageConnectionTest recusa código aberto', schema: 'AiUsageConnectionTest', data: { ...examples.AiUsageConnectionTest, code: 'any text' } },
];
export const endpoints = [
  ['get', '/v1/system-tables', 'dados', 'SystemTableList'],
  ['get', '/v1/system-tables/ai/gateway_usage', 'dados', 'AiGatewayUsagePage'],
  ['post', '/v1/ai-usage-connections', 'dados', 'AiUsageConnection', 'AiUsageConnectionRequest'],
  ['get', '/v1/ai-usage-connections', 'dados', 'AiUsageConnectionPage'],
  ['post', '/v1/ai-usage-connections/{id}/test', 'dados', 'AiUsageConnectionTest', 'ODataTestRequest'],
];
export function decorateOperation(method, path, operation) {
  if (path === '/v1/system-tables/ai/gateway_usage') {
    operation.description = 'Workspace administrator or metastore admin only (the others receive 403). A line per call to the AI Gateway from workspace, from the youngest to the oldest; no prompt, answer or key. limit from 1 to 1000 (default 100); truncated says there are more lines.';
    operation.parameters.push({ name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 1000, default: 100 } });
  }
  if (path === '/v1/ai-usage-connections/{id}/test') {
    operation.responses['200'] = operation.responses['201'];
    delete operation.responses['201'];
    operation.description = 'Without the REST runtime (slice 3) the key is not checked in the provider: returns state=failed with closed credential code and availableSource, the gateway table that works without credentials.';
  }
}
