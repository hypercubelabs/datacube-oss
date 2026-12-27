import { arr, bool, dictionary, en, id, int, literal, nullable, obj, ref, str } from './common.mjs';
import { apps } from './apps.mjs';
import { actions } from './actions.mjs';
const type = { ...ref('ResourceRef'), allOf: [{ type: 'object', properties: { kind: literal('object-type'), version: { type: 'string', pattern: '^(current|v[1-9][0-9]{0,8})$' } } }] };
const filters = { ...actions.ObjectQuery.properties.filters, maxItems: 8 };
const selector = { type: 'string', pattern: '^(draft|published|v[1-9][0-9]{0,8})$' };
const filterBindings = arr(obj({ property: id, operator: en('eq', 'lt', 'gt', 'contains'), variable: id }), 0, 8);
const facetQuery = obj({ type, filters });
// DAT-128: a widget follows the selected object in another widget (selection variable): property = sourceProperty of the selected object.
const selectionBindings = arr(obj({ property: id, variable: id, sourceProperty: id }), 0, 4);
const actionRef = { ...ref('ResourceRef'), allOf: [{ type: 'object', properties: { kind: literal('action'), version: { type: 'string', pattern: '^v[1-9][0-9]{0,8}$' } } }] };
const metricOp = en('count', 'sum', 'avg', 'min', 'max');
// DAT-266 (ONT-18): Function widget, as Foundry does ("Use this function" in Workshop). Sets a published version; each parameter comes
// from a fixed value (input) or a module variable (inputBindings: selection for object or list of objects, filter for simple value).
// with the identity itself and reads the result by widget (resultId = execution id).
const semver = { type: 'string', pattern: '^(0|[1-9][0-9]{0,5})\\.(0|[1-9][0-9]{0,5})\\.(0|[1-9][0-9]{0,5})$' };
const inputBindings = arr(obj({ parameter: id, variable: id }), 0, 20);
export const schemas = {
  AnalysisObjectsQuery: { ...actions.ObjectQuery, properties: { ...actions.ObjectQuery.properties, type, cursor: literal(null), limit: int(1, 100) } },
  AnalysisAggregateQuery: obj({ type, filters, measures: arr({ oneOf: [obj({ op: literal('count'), property: id }, ['property']), obj({ op: en('sum', 'avg', 'min', 'max'), property: id })] }, 1, 20), groupBy: arr(id, 0, 2), timeSeries: obj({ property: id, interval: en('day', 'week', 'month', 'year') }), limit: int(1, 1000) }, ['groupBy', 'timeSeries', 'limit']),
  AnalysisGraphQuery: obj({ startObjectId: id, maxHops: int(1, 5), maxNodes: int(1, 500), relationTypes: arr(id, 0, 20) }, ['relationTypes']),
  AnalysisPathQuery: obj({ fromObjectId: id, toObjectId: id, maxHops: int(1, 5), maxNodes: int(1, 500), relationTypes: arr(id, 0, 20) }, ['relationTypes']),
  AnalysisGeoQuery: obj({ type, filters, latitudeProperty: id, longitudeProperty: id, geometryProperty: id, bounds: obj({ west: { type: 'number', minimum: -180, maximum: 180 }, south: { type: 'number', minimum: -90, maximum: 90 }, east: { type: 'number', minimum: -180, maximum: 180 }, north: { type: 'number', minimum: -90, maximum: 90 } }), grid: obj({ columns: int(1, 100), rows: int(1, 100) }), limit: int(1, 1000), cursor: nullable(str(2048)), select: arr(id, 1, 50), q: str(256) }, ['latitudeProperty', 'longitudeProperty', 'geometryProperty', 'grid', 'limit', 'cursor', 'select', 'q']),
  AnalysisCard: { oneOf: ['objects', 'aggregate', 'graph', 'path', 'geo'].map(kind => obj({ id, title: str(120), kind: literal(kind), query: ref(`Analysis${kind[0].toUpperCase() + kind.slice(1)}Query`) })) },
  WorkshopVariable: { oneOf: [obj({ name: id, kind: literal('selection'), objectType: type }), obj({ name: id, kind: literal('filter'), valueType: en('string', 'integer', 'decimal', 'double', 'boolean', 'timestamp', 'date') })] },
  WorkshopSection: obj({ id, title: str(120), widgets: arr(id, 0, 20) }),
  WorkshopPage: obj({ id, title: str(120), sections: arr(ref('WorkshopSection'), 1, 20) }),
  WorkshopWidget: { oneOf: [
    obj({ id, title: str(120), kind: literal('object_table'), query: ref('AnalysisObjectsQuery'), filterBindings, selectionVariable: id }, ['filterBindings', 'selectionVariable']),
    obj({ id, title: str(120), kind: literal('property'), query: obj({ type }), property: id, selectionVariable: id }),
    obj({ id, title: str(120), kind: literal('filter'), query: facetQuery, property: id, variable: id, filterBindings }, ['filterBindings']),
    obj({ id, title: str(120), kind: literal('chart'), query: facetQuery, property: id, chartType: en('bar', 'pie'), filterBindings }, ['filterBindings']),
    obj({ id, title: str(120), kind: literal('action_button'), query: obj({ type }), definition: { ...ref('ResourceRef'), allOf: [{ type: 'object', properties: { kind: literal('action'), version: { type: 'string', pattern: '^v[1-9][0-9]{0,8}$' } } }] }, selectionVariable: id, input: ref('ParameterValues'), inputBindings: arr(obj({ parameter: id, variable: id }), 0, 20) }),
    obj({ id, title: str(120), kind: literal('metric'), query: facetQuery, op: metricOp, property: id, filterBindings, selectionBindings }, ['property', 'filterBindings', 'selectionBindings']),
    obj({ id, title: str(120), kind: literal('timeline'), query: facetQuery, property: id, labelProperty: id, direction: en('asc', 'desc'), filterBindings, selectionBindings, selectionVariable: id }, ['filterBindings', 'selectionBindings', 'selectionVariable']),
    obj({ id, title: str(120), kind: literal('map'), query: facetQuery, latitudeProperty: id, longitudeProperty: id, labelProperty: id, filterBindings, selectionBindings, selectionVariable: id }, ['labelProperty', 'filterBindings', 'selectionBindings', 'selectionVariable']),
    obj({ id, title: str(120), kind: literal('form'), query: obj({ type }), definition: actionRef, fields: arr(id, 0, 50), selectionVariable: id, inputBindings: arr(obj({ parameter: id, variable: id }), 0, 20) }, ['fields', 'selectionVariable', 'inputBindings']),
    obj({ id, title: str(120), kind: literal('agent_chat'), agentId: id }),
    obj({ id, title: str(120), kind: literal('function'), functionId: id, version: semver, input: { ...dictionary(ref('FunctionArgument')), maxProperties: 20 }, inputBindings }, ['input', 'inputBindings']),
  ] },
  WorkshopProposalRequest: obj({ version: selector, state: ref('ParameterValues') }),
  WorkshopWidgetPage: { oneOf: [
    obj({ kind: literal('object_table'), widgetId: id, items: arr(ref('ObjectRecord'), 0, 100), nextCursor: nullable(str(2048)), count: int(), policyVersion: id }),
    obj({ kind: literal('property'), widgetId: id, object: nullable(ref('ObjectRef')), value: nullable(ref('TypedValue')) }),
    obj({ kind: en('filter', 'chart'), widgetId: id, values: arr(obj({ value: ref('TypedValue'), count: int() }), 0, 100), partial: bool }),
    obj({ kind: literal('action_button'), widgetId: id, definition: ref('ResourceRef'), proposalOnly: literal(true) }),
    obj({ kind: literal('metric'), widgetId: id, op: metricOp, property: nullable(id), value: nullable(str(64)), exact: literal(true) }),
    obj({ kind: literal('timeline'), widgetId: id, items: arr(ref('ObjectRecord'), 0, 100), count: int(), policyVersion: id }),
    obj({ kind: literal('map'), widgetId: id, features: arr(obj({ objectId: id, longitude: { type: 'number', minimum: -180, maximum: 180 }, latitude: { type: 'number', minimum: -90, maximum: 90 }, properties: dictionary(ref('TypedValue')) }, ['properties']), 0, 500), matchedCount: int(0), partial: bool }),
    obj({ kind: literal('form'), widgetId: id, definition: ref('ResourceRef'), proposalOnly: literal(true) }),
    obj({ kind: literal('agent_chat'), widgetId: id, agentId: id }),
    obj({ kind: literal('function'), widgetId: id, functionId: id, version: semver, parameters: arr(ref('FunctionParameter'), 0, 20), output: ref('FunctionOutput'), deprecated: bool, missing: arr(id, 0, 20), execution: nullable(ref('OntologyFunctionExecution')) }),
  ] },
  WorkshopFunctionRunRequest: obj({ version: selector, state: ref('ParameterValues') }),
};
// DAT-270 (ANL-01): Quiver panel within the Workshop, created by the "Create dashboard" of the analysis. The widget points to the publication of the
// analysis (published accompanies each new publication); the reading checks if the viewer reads the analysis and returns the published cards, which each
// reader calculates by the routes /v1/objects:* with its own identity.
const analysisRef = { ...ref('ResourceRef'), allOf: [{ type: 'object', properties: { kind: literal('app'), version: { type: 'string', pattern: '^(published|v[1-9][0-9]{0,8})$' } } }] };
schemas.WorkshopWidget.oneOf.push(obj({ id, title: str(120), kind: literal('quiver_dashboard'), analysis: analysisRef }));
schemas.WorkshopWidgetPage.oneOf.push(obj({ kind: literal('quiver_dashboard'), widgetId: id, analysis: ref('ResourceRef'), title: str(256), cards: arr(ref('AnalysisCard'), 0, 50) }));
apps.AppWidget.oneOf.push(ref('WorkshopWidget'));
apps.AppWidgetPage.oneOf.push(ref('WorkshopWidgetPage'));
apps.AppWidgetReadRequest.properties.state = ref('ParameterValues');
apps.AppDraftRequest.properties.kind = en('dashboard', 'operational', 'analysis');
apps.AppDraftRequest.properties.cards = arr(ref('AnalysisCard'), 0, 50);
apps.ApplicationVersion.properties.cards = arr(ref('AnalysisCard'), 0, 50);
for (const schema of [apps.AppDraftRequest, apps.ApplicationVersion]) {
  schema.properties.pages = arr(ref('WorkshopPage'), 1, 20);
  schema.properties.variables = arr(ref('WorkshopVariable'), 0, 50);
}
const typeRef = { tenantId: 'tenant', workspaceId: 'workspace', kind: 'object-type', id: 'order', version: 'current' };
export const examples = {
  AnalysisObjectsQuery: { type: typeRef, filters: [], select: ['status'], orderBy: [{ property: 'status', direction: 'asc' }], cursor: null, limit: 20 },
  AnalysisAggregateQuery: { type: typeRef, filters: [], measures: [{ op: 'count' }], groupBy: ['status'], limit: 100 },
  AnalysisGraphQuery: { startObjectId: 'order:1', maxHops: 2, maxNodes: 100 },
  AnalysisPathQuery: { fromObjectId: 'order:1', toObjectId: 'order:2', maxHops: 2, maxNodes: 100 },
  AnalysisGeoQuery: { type: typeRef, filters: [], latitudeProperty: 'lat', longitudeProperty: 'lon', bounds: { west: -180, south: -90, east: 180, north: 90 }, limit: 100 },
};
examples.AnalysisCard = { id: 'totals', title: 'Pedidos', kind: 'aggregate', query: examples.AnalysisAggregateQuery };
Object.assign(examples, {
  WorkshopVariable: { name: 'selected', kind: 'selection', objectType: typeRef },
  WorkshopSection: { id: 'main', title: 'Principal', widgets: ['queue'] },
  WorkshopPage: { id: 'triage', title: 'Triagem', sections: [{ id: 'main', title: 'Principal', widgets: ['queue'] }] },
  WorkshopWidget: { id: 'queue', title: 'Fila', kind: 'object_table', query: examples.AnalysisObjectsQuery, selectionVariable: 'selected' },
  WorkshopProposalRequest: { version: 'published', state: { selected: { type: 'string', value: 'order:1' } } },
  WorkshopFunctionRunRequest: { version: 'published', state: { selected: { type: 'string', value: 'order:1' } } },
  WorkshopWidgetPage: { kind: 'chart', widgetId: 'totals', values: [{ value: { type: 'string', value: 'open' }, count: 3 }], partial: false },
});
export const rejected = Object.keys(schemas).map(schema => ({ schema, name: schema + '-campo-extra', data: { ...examples[schema], unexpected: true } }));
rejected.push({ schema: 'AnalysisCard', name: 'card-sem-codigo', data: { ...examples.AnalysisCard, query: { sql: 'SELECT *' } } });
rejected.push({ schema: 'WorkshopWidget', name: 'function-sem-versao', data: { id: 'credit', title: 'Crédito', kind: 'function', functionId: 'ofn-creditOf' } });
rejected.push({ schema: 'WorkshopWidget', name: 'function-versao-nao-semver', data: { id: 'credit', title: 'Crédito', kind: 'function', functionId: 'ofn-creditOf', version: 'latest' } });
export const endpoints = [['delete','/v1/apps/{id}','aplicacoes','WorkspaceEntry'],['get', '/v1/apps/{id}/published', 'aplicacoes', 'ApplicationVersion'], ['post', '/v1/apps/{id}/widgets/{widgetId}/proposals', 'aplicacoes', 'ActionProposal', 'WorkshopProposalRequest'], ['post', '/v1/apps/{id}/widgets/{widgetId}/executions', 'aplicacoes', 'OntologyFunctionExecution', 'WorkshopFunctionRunRequest']];
export function decorateOperation(method, path, operation) {
  if(method==='delete'&&path==='/v1/apps/{id}'){for(const name of ['IdempotencyKey','IfMatch'])if(!operation.parameters.some(p=>p.$ref===`#/components/parameters/${name}`))operation.parameters.push({$ref:`#/components/parameters/${name}`});operation['x-implementation-status']='implemented';operation.description='Move the document to Trash, preserving versions. Owner/admin, current revision and writing policy are checked; resource missing or already in the trash answers404.';operation.responses['204'].description='Moved to Trash. Resource missing or already in the trash answer404.';return;}
  if (path === '/v1/apps/{id}/widgets/{widgetId}/executions') {
    operation['x-implementation-status'] = 'implemented';
    operation.description = 'Wheel Function fixed in the Function widget (DAT-266, ONT-18) with the identity of those who see: reading the application, running the Function and reading the past objects are now checked. The arguments come from the widget and ephemeral state (variables). If-Match is the application revision. The execution is asynchronous: read the result in :read with resultId = run id.';
  }
  if (path !== '/v1/apps/{id}/widgets/{widgetId}/proposals' && path !== '/v1/apps/{id}/widgets/{widgetId}/executions') return;
  for (const name of ['IdempotencyKey', 'IfMatch']) if (!operation.parameters.some(p => p.$ref === `#/components/parameters/${name}`)) operation.parameters.push({ $ref: `#/components/parameters/${name}` });
}
