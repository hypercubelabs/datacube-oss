// DAT-95: Limited results, exact; never silent approach.
import { arr, bool, dictionary, id, int, literal, nullable, obj, ref, str } from './common.mjs';
const node = obj({ objectId: id, typeId: id, revision: int(1) });
const edge = obj({ id, relationType: id, sourceObjectId: id, targetObjectId: id });
export const schemas = {
  ObjectAggregateResult: obj({ groups: arr(obj({ keys: arr(nullable({ type: 'string' }), 0, 2), timeBucket: nullable(str()), values: arr(nullable({ type: 'string' }), 1, 20) }), 0, 1000), exact: literal(true), policyVersion: id }),
  ObjectGraphResult: obj({ nodes: arr(node, 0, 500), edges: arr(edge, 0, 2000), maxHops: int(1, 5), exact: literal(true) }),
  ObjectPathResult: obj({ found: bool, nodes: arr(node, 0, 6), edges: arr(edge, 0, 5), exact: literal(true) }),
  ObjectGeoResult: obj({ features: arr(obj({ objectId: id, longitude: { type: 'number', minimum: -180, maximum: 180 }, latitude: { type: 'number', minimum: -90, maximum: 90 }, properties: dictionary(ref('TypedValue')) }, ['properties']), 0, 1000), cells: arr(obj({ column: int(0, 99), row: int(0, 99), count: int(1, 10000) }), 0, 1000), matchedCount: int(0), exact: literal(true), policyVersion: id, nextCursor: nullable(str(2048)) }, ['nextCursor']),
  ObjectGraphRequest: { oneOf: [ref('GraphQuery'), ref('AnalysisGraphQuery')] },
  ObjectGeoRequest: { oneOf: [ref('GeoQuery'), ref('AnalysisGeoQuery')] },
  ObjectGraphResponse: { oneOf: [ref('GraphPage'), ref('ObjectGraphResult')] },
  ObjectGeoResponse: { oneOf: [ref('ObjectPage'), ref('ObjectGeoResult')] },
  AnalysisDraftRequest: obj({ title: str(256), cards: arr(ref('AnalysisCard'), 0, 50) }),
};
export const examples = {
  ObjectAggregateResult: { groups: [{ keys: [], timeBucket: null, values: ['10'] }], exact: true, policyVersion: 'pv1' },
  ObjectGraphResult: { nodes: [], edges: [], maxHops: 2, exact: true },
  ObjectPathResult: { found: false, nodes: [], edges: [], exact: true },
  ObjectGeoResult: { features: [], cells: [], matchedCount: 0, exact: true, policyVersion: 'pv1' },
  ObjectGraphRequest: { startObjectId: 'order:1', maxHops: 2, maxNodes: 100 },
  ObjectGraphResponse: { nodes: [], edges: [], maxHops: 2, exact: true },
  ObjectGeoResponse: { features: [], cells: [], matchedCount: 0, exact: true, policyVersion: 'pv1' },
  ObjectGeoRequest: { type: { tenantId: 'tenant', workspaceId: 'workspace', kind: 'object-type', id: 'order', version: 'current' }, filters: [], latitudeProperty: 'lat', longitudeProperty: 'lon', bounds: { west: -180, south: -90, east: 180, north: 90 } },
  AnalysisDraftRequest: { title: 'Análise', cards: [] },
};
export const rejected = Object.keys(schemas).map(schema => ({ schema, name: schema + '-campo-extra', data: { ...examples[schema], unexpected: true } }));
export const endpoints = [
  ['post', '/v1/objects:aggregate', 'ontologia', 'ObjectAggregateResult', 'AnalysisAggregateQuery'],
  ['post', '/v1/objects:path', 'ontologia', 'ObjectPathResult', 'AnalysisPathQuery'],
  ['get', '/v1/analyses', 'aplicacoes', 'ApplicationPage'],
  ['post', '/v1/analyses', 'aplicacoes', 'ApplicationVersion', 'AnalysisDraftRequest'],
  ['get', '/v1/analyses/{id}', 'aplicacoes', 'ApplicationVersion'],
  ['put', '/v1/analyses/{id}/draft', 'aplicacoes', 'ApplicationVersion', 'AnalysisDraftRequest'],
  ['post', '/v1/analyses/{id}/publish', 'aplicacoes', 'ApplicationVersion'],
  ['get', '/v1/analyses/{id}/versions/{version}', 'aplicacoes', 'ApplicationVersion'],
];
export function decorateOperation(method, path, operation) {
  const schema = name => ({ $ref: `./datacube.schema.json#/$defs/${name}` });
  if (method === 'post' && ['/v1/objects:graph', '/v1/objects:geo'].includes(path)) {
    const graph = path.endsWith(':graph');
    operation.requestBody.content['application/json'].schema = schema(graph ? 'ObjectGraphRequest' : 'ObjectGeoRequest');
    operation.responses['200'].content['application/json'].schema = schema(graph ? 'ObjectGraphResponse' : 'ObjectGeoResponse');
  }
  if (method === 'post' && /^\/v1\/objects:(aggregate|graph|path|geo)$/.test(path)) {
    if (operation.responses['201']) { operation.responses['200'] = operation.responses['201']; delete operation.responses['201']; }
    operation.parameters = operation.parameters.filter(p => !p.$ref?.endsWith('/IdempotencyKey'));
    operation.description = 'Authorized consultation before filters and limits. Global deadline 3s; cost exceeded: 429, no partial results. Legacy format graph/geo still responds 422.';
  }
  if (path.startsWith('/v1/analyses') && method === 'put') operation.parameters.push({ $ref: '#/components/parameters/IdempotencyKey' }, { $ref: '#/components/parameters/IfMatch' });
}
