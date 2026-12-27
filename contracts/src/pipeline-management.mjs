import { arr, bool, en, id, int, literal, nullable, obj, ref, str, time } from './common.mjs';
const name = { type: 'string', pattern: '^[A-Za-z_][A-Za-z0-9_]{0,62}$' };
export const schemas = {
  // DAT-248 (JOB-19): The file is SQL (a SELECT) or Python (a @dp.table function that returns the lines), as in Data Flows Declarative Pipelines.
  DeclarativeSource: obj({ name, language: en('sql', 'python'), sql: str(100000), python: str(100000), dependsOn: arr(name, 0, 50), inputs: arr(obj({ alias: name, snapshot: ref('SnapshotRef'), followLatest: bool }, ['followLatest']), 0, 50), outputSchema: ref('LogicalSchema') }, ['language', 'sql', 'python']),
  DeclarativePipelineRequest: obj({ name: str(200), catalog: name, schema: name, mode: en('triggered', 'continuous'), dialect: literal('sqlite'), runtime: ref('ResourceRef'), budget: ref('Budget'), sources: arr(ref('DeclarativeSource'), 1, 50),
    // DAT-278 (JOB-22): where updates run: serverless (default pool) or a chosen computer pool.
    compute: { oneOf: [obj({ kind: literal('serverless') }), obj({ kind: literal('pool'), poolId: id })] } }, ['compute']),
  DeclarativePipeline: obj({ id, definition: ref('DeclarativePipelineRequest'), revision: int(1), createdBy: id, createdAt: time, updatedAt: time }),
  // DAT-278 (JOB-17/18/21): only the tables chosen (Run file, table selection) or only validate without saving (Dry run).
  DeclarativeUpdateRequest: obj({ fullRefresh: bool, refreshSelection: { ...arr(name, 1, 50), uniqueItems: true }, validateOnly: bool }, ['refreshSelection', 'validateOnly']),
  DeclarativeUpdateNode: obj({ name, datasetId: nullable(id), runId: nullable(id), state: en('pending', 'running', 'completed', 'skipped', 'failed', 'canceled'), rowsWritten: nullable(int(0, Number.MAX_SAFE_INTEGER)), durationMs: nullable(int(0, Number.MAX_SAFE_INTEGER)), snapshot: nullable(ref('SnapshotRef')) }),
  DeclarativeUpdate: obj({ id, pipelineId: id, revision: int(1), fullRefresh: bool, state: en('running', 'stopping', 'completed', 'failed', 'canceled'), nodes: arr(ref('DeclarativeUpdateNode'), 1, 50), createdAt: time, finishedAt: nullable(time), failureCode: nullable(str(80)), failureMessage: nullable(str(500)), validateOnly: bool, refreshSelection: arr(name, 1, 50), continuous: bool }, ['failureMessage', 'validateOnly', 'refreshSelection', 'continuous']),
  DeclarativeEvent: obj({ sequence: int(1), updateId: id, node: nullable(name), state: str(40), strategy: en('recompute_replace', 'unchanged_skip', 'lifecycle', 'not_selected', 'validate', 'new_data'), timestamp: time }),
  DeclarativeGraph: obj({ pipelineId: id, updateId: nullable(id), nodes: arr(obj({ name, dependsOn: arr(name, 0, 50), datasetId: nullable(id), state: str(40), rowsWritten: nullable(int(0, Number.MAX_SAFE_INTEGER)), durationMs: nullable(int(0, Number.MAX_SAFE_INTEGER)) }), 1, 50) }),
  DeclarativeCommand: obj({}),
};
for (const [name, item] of [['DeclarativePipelinePage', 'DeclarativePipeline'], ['DeclarativeUpdatePage', 'DeclarativeUpdate'], ['DeclarativeEventPage', 'DeclarativeEvent']]) schemas[name] = obj({ items: arr(ref(item), 0, 100), nextCursor: nullable(str(2048)) });
const root = '/v1/declarative-pipelines';
export const endpoints = [
  ['get', root, 'transformacao', 'DeclarativePipelinePage'], ['post', root, 'transformacao', 'DeclarativePipeline', 'DeclarativePipelineRequest'],
  ['get', `${root}/{id}`, 'transformacao', 'DeclarativePipeline'], ['patch', `${root}/{id}`, 'transformacao', 'DeclarativePipeline', 'DeclarativePipelineRequest'], ['delete', `${root}/{id}`, 'transformacao', 'DeclarativeCommand'],
  ['post', `${root}/{id}/updates`, 'transformacao', 'DeclarativeUpdate', 'DeclarativeUpdateRequest'], ['get', `${root}/{id}/updates`, 'transformacao', 'DeclarativeUpdatePage'],
  ['get', `${root}/{id}/updates/{updateId}`, 'transformacao', 'DeclarativeUpdate'], ['post', `${root}/{id}/updates/{updateId}/stop`, 'transformacao', 'DeclarativeUpdate', 'DeclarativeCommand'],
  ['get', `${root}/{id}/events`, 'transformacao', 'DeclarativeEventPage'], ['get', `${root}/{id}/graph`, 'transformacao', 'DeclarativeGraph'],
];
schemas.DeclarativeSource.allOf = [{ if: { properties: { language: { const: 'python' } }, required: ['language'] }, then: { required: ['python'], not: { required: ['sql'] } }, else: { required: ['sql'], not: { required: ['python'] } } }];
export function decorateOperation(method, path, operation) {
  if (!path.startsWith(root)) return;
  const add = name => { if (!operation.parameters.some(p => p.$ref === `#/components/parameters/${name}`)) operation.parameters.push({ $ref: `#/components/parameters/${name}` }); };
  if (method !== 'get') { add('IdempotencyKey'); if (path.includes('{id}')) add('IfMatch'); }
  if (method === 'get' && [root, `${root}/{id}/events`, `${root}/{id}/updates`].includes(path)) { add('Cursor'); operation.parameters.push({ name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } }); }
  if (path.endsWith('/graph')) operation.parameters.push({ name: 'updateId', in: 'query', schema: id });
  if (method === 'post' && path.includes('/updates')) { operation.responses['202'] = operation.responses['201']; delete operation.responses['201']; operation.responses['202'].links = { status: { operationId: 'get__v1_declarative_pipelines_id_updates_updateId_', parameters: { id: '$' + 'response.body#/pipelineId', updateId: '$' + 'response.body#/id' } } }; operation.responses['202'].headers.Location = { schema: { type: 'string' }, description: 'Monitor /v1/declarative-pipelines/{id}/updates/{updateId}.' }; }
}
const t = '2026-10-23T12:00:00Z';
const source = { name: 'totals', sql: 'SELECT 1 AS n', dependsOn: [], inputs: [], outputSchema: { schemaVersion: 'v1', columns: [{ name: 'n', type: 'integer', nullable: false }] } };
const definition = { name: 'Totais', catalog: 'main', schema: 'default', mode: 'triggered', dialect: 'sqlite', runtime: { tenantId: 'tenant', workspaceId: 'workspace', kind: 'runtime', id: 'python', version: '1' }, budget: { cpuMillis: 1000, memoryBytes: 134217728, timeoutSeconds: 30, inputBytes: 1048576, outputBytes: 1048576, egressHosts: [], maxCalls: 0 }, sources: [source] };
const pipeline = { id: 'pipeline', definition, revision: 1, createdBy: 'ana', createdAt: t, updatedAt: t };
const node = { name: 'totals', datasetId: 'dataset', runId: null, state: 'pending', rowsWritten: null, durationMs: null, snapshot: null };
const update = { id: 'update', pipelineId: 'pipeline', revision: 1, fullRefresh: true, state: 'running', nodes: [node], createdAt: t, finishedAt: null, failureCode: null };
const event = { sequence: 1, updateId: 'update', node: null, state: 'running', strategy: 'lifecycle', timestamp: t };
export const examples = { DeclarativeSource: source, DeclarativePipelineRequest: definition, DeclarativePipeline: pipeline, DeclarativeUpdateRequest: { fullRefresh: true }, DeclarativeUpdateNode: node, DeclarativeUpdate: update, DeclarativeEvent: event, DeclarativeCommand: {}, DeclarativeGraph: { pipelineId: 'pipeline', updateId: null, nodes: [{ name: 'totals', dependsOn: [], datasetId: null, state: 'defined', rowsWritten: null, durationMs: null }] }, DeclarativePipelinePage: { items: [pipeline], nextCursor: null }, DeclarativeUpdatePage: { items: [update], nextCursor: null }, DeclarativeEventPage: { items: [event], nextCursor: null } };
export const rejected = Object.keys(schemas).map(schema => ({ schema, name: schema + '-campo-extra', data: { ...examples[schema], unexpected: true } }));
rejected.push({ schema: 'DeclarativeSource', name: 'DeclarativeSource-python-com-sql', data: { ...source, language: 'python', python: '@dp.table\ndef totals():\n    return []' } }, { schema: 'DeclarativeSource', name: 'DeclarativeSource-python-sem-codigo', data: { name: 'totals', language: 'python', dependsOn: [], inputs: [], outputSchema: source.outputSchema } });
