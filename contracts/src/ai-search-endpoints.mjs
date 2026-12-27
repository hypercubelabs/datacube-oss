import { arr, en, id, int, nullable, obj, ref, resource, str, time } from './common.mjs';

const name = { ...str(50), pattern: '^[a-z0-9_.-]+$' };
const endpointType = en('STANDARD', 'STORAGE_OPTIMIZED');
const indexIds = { ...arr(id, 0, 8), uniqueItems: true };

export const schemas = {
  AiSearchEndpoint: resource({
    name, endpointType, ownerSubjectId: id, indexes: arr(ref('SemanticIndex'), 0, 8),
    state: en('empty', 'online', 'unavailable'), revision: int(1), createdAt: time, updatedAt: time,
  }),
  AiSearchEndpointPage: obj({ items: arr(ref('AiSearchEndpoint'), 0, 100), nextCursor: nullable(str(2048)) }),
  AiSearchEndpointCreateRequest: obj({ name, endpointType, targetQps: int(1, 100000) }, ['targetQps']),
  AiSearchEndpointUpdateRequest: { ...obj({ name, indexIds }, ['name', 'indexIds']), minProperties: 1 },
  AiSearchEndpointQueryRequest: obj({ indexId: id, query: str(256), limit: int(1, 20) }, ['limit']),
};

const endpoint = {
  ref: { tenantId: 'tenant-1', workspaceId: 'workspace-1', kind: 'ai-search-endpoint', id: 'search-1', version: '1' },
  name: 'knowledge-search', endpointType: 'STANDARD', ownerSubjectId: 'ana', indexes: [],
  state: 'empty', revision: 1, createdAt: '2026-11-07T12:00:00Z', updatedAt: '2026-11-07T12:00:00Z',
};
export const examples = {
  AiSearchEndpoint: endpoint,
  AiSearchEndpointPage: { items: [endpoint], nextCursor: null },
  AiSearchEndpointCreateRequest: { name: endpoint.name, endpointType: 'STANDARD' },
  AiSearchEndpointUpdateRequest: { indexIds: ['index-1'] },
  AiSearchEndpointQueryRequest: { indexId: 'index-1', query: 'plano de entrega', limit: 5 },
};
export const rejected = Object.entries(examples).map(([schema, data]) => ({
  name: `${schema}: objeto fechado`, schema, data: { ...data, unexpected: true },
}));
export const endpoints = [
  ['get', '/v1/ai-search/endpoints', 'fundacao', 'AiSearchEndpointPage'],
  ['post', '/v1/ai-search/endpoints', 'fundacao', 'AiSearchEndpoint', 'AiSearchEndpointCreateRequest'],
  ['get', '/v1/ai-search/endpoints/{id}', 'fundacao', 'AiSearchEndpoint'],
  ['patch', '/v1/ai-search/endpoints/{id}', 'fundacao', 'AiSearchEndpoint', 'AiSearchEndpointUpdateRequest'],
  ['delete', '/v1/ai-search/endpoints/{id}', 'fundacao', 'AiSearchEndpoint'],
  ['post', '/v1/ai-search/endpoints/{id}/query', 'tess', 'SemanticSearch', 'AiSearchEndpointQueryRequest'],
];
export function decorateOperation(method, path, operation) {
  if (!path.startsWith('/v1/ai-search/endpoints')) return;
  if (method === 'get' && path === '/v1/ai-search/endpoints') {
    operation.parameters.push({ $ref: '#/components/parameters/Cursor' }, {
      name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
    });
  }
  if (!path.endsWith('/query') && method !== 'delete')
    operation.description = 'Access by PAT requires foundation for the endpoint and tess:read for the projection of authorized indices.';
  if (method !== 'get') {
    const headers = ['IdempotencyKey', ...(['patch', 'delete'].includes(method) ? ['IfMatch'] : [])];
    for (const name of headers) {
      if (!operation.parameters.some(parameter => parameter.$ref?.endsWith('/' + name)))
        operation.parameters.push({ $ref: '#/components/parameters/' + name });
    }
    operation.parameters = operation.parameters.filter(parameter => !['limit', 'cursor'].includes(parameter.name));
  }
  if (path.endsWith('/query')) {
    operation.description = 'Admits an associated and authorized index search, with If-Match for endpoint review. PAT requires fundacao:read and tess:write.';
    const response = operation.responses['201'];
    response.headers = { ...response.headers, Location: { description: 'Vector consultation monitor.', schema: { type: 'string', format: 'uri-reference' } } };
    response.links = { status: { operationId: 'get__v1_semantic_searches_id_', parameters: { id: '$response.body#/id' } } };
    operation.responses['202'] = response;
    delete operation.responses['201'];
  }
}
