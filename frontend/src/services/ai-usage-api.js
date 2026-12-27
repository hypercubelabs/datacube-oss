import {mutate, request, segment} from '../real/api.js';

// Reference "Anthropic" and "OpenAI" cards (CON-12): use of the provider with the Admin API key. Without the key, Datacube AI Gateway table is now available.
export const AI_USAGE_SOURCES = Object.freeze({'databricks-anthropic': 'anthropic', 'databricks-openai': 'openai'});
export const AI_USAGE_NAMES = Object.freeze({anthropic: 'Anthropic', openai: 'OpenAI'});
export const GATEWAY_USAGE_TABLE = 'system.ai.gateway_usage';
export const INFERENCE_PAYLOAD_TABLE = 'system.ai.inference_payload';
export const INFERENCE_PAYLOAD_SQL = `SELECT request_time, requester_id, request, response, input_tokens, output_tokens FROM ${INFERENCE_PAYLOAD_TABLE} ORDER BY request_time DESC LIMIT 100`;
export const GATEWAY_USAGE_SQL = `SELECT model, status, sum(input_tokens) AS input_tokens, sum(output_tokens) AS output_tokens, sum(requests) AS requests FROM ${GATEWAY_USAGE_TABLE} GROUP BY model, status ORDER BY requests DESC`;
export const aiUsageApi = {
  // Empty list for non-administra: card is disabled and table does not appear in the catalog.
  tables: async signal => (await request('/v1/system-tables', {signal})).body.items,
  connections: async signal => (await request('/v1/ai-usage-connections', {signal})).body.items,
  connect: async body => (await mutate('/v1/ai-usage-connections', body)).body,
  test: async id => (await mutate('/v1/ai-usage-connections/' + segment(id) + '/test', {})).body,
};
