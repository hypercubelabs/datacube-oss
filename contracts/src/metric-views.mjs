import { arr, en, id, int, literal, nullable, obj, ref, resource, str, time } from './common.mjs';

// DAT-91: The specification version is independent of the object revision/publication.
export const metricViews = {
  MetricViewWindow: obj({order: str(128), range: str(256), semiadditive: en('first','last'), offset: {anyOf:[str(256),int(-1000000,1000000)]}}, ['semiadditive','offset']),
  MetricViewPartition: obj({include: arr(str(128), 1, 100), outer_aggregate: en('SUM', 'AVG', 'MIN', 'MAX', 'COUNT', 'COUNT_DISTINCT', 'MEDIAN', 'STDDEV_SAMP')}),
  MetricViewParameter: obj({name: str(128), data_type: str(64), default: {anyOf: [{type:'string',maxLength:4096},{type:'number'},{type:'boolean'},{type:'null'}]}}, ['default']),
  MetricViewDefinition: obj({
    version: en('0.1', '1.1'), source: str(4096),
    dimensions: arr(obj({ name: str(128), expr: str(4096) }), 0, 100),
    measures: arr(obj({ name: str(128), expr: str(4096), partition: ref('MetricViewPartition'), window: arr(ref('MetricViewWindow'),1,8) }, ['partition','window']), 1, 100),
    filter: str(4096),
    joins: arr(obj({ name: id, source: str(4096), on: str(4096) }), 0, 10),
    parameters: arr(ref('MetricViewParameter'), 0, 50),
  }, ['filter', 'joins', 'parameters']),
  // DAT-248 (R6A): The editor records the reference YAML (version, comment, source, filter, joins, fields/dimensions, measures).
  // `yaml` or `definition` comes, never both: the server converts YAML to the definition that the engine query and refuses,
  // with the reason, what the Datacube engine does not run (SQL source, nested joins, materialization).
  MetricViewRequest: obj({ metricId: id, name: str(256), definition: ref('MetricViewDefinition'), yaml: str(200000) }, ['definition', 'yaml']),
  // Preview without Save: id pretendido/atual, YAML and optional warehouse. The server fixes limit, budget and SQL.
  MetricViewPreviewRequest: obj({ metricId: id, yaml: str(200000), computePoolId: id, parameters:ref('ParameterValues'), groupBy: arr(str(128),0,100) }, ['computePoolId','parameters','groupBy']),
  // yaml is the recorded text (or the generated one of the definition, for what was born without YAML); comment is `comment` of YAML.
  // state 'retired' is the trash: only the owner sees it (GET and ?trashed=true) and brings it back by POST /restore.
  MetricView: resource({ name: str(256), definition: ref('MetricViewDefinition'), yaml: str(200000), comment: nullable(str(4096)), revision: int(1), publishedVersion: nullable(int(1)), state: en('draft', 'published', 'retired'), ownerSubjectId: id, createdAt: time, updatedAt: time }),
  MetricViewPage: obj({ items: arr(ref('MetricView'), 0, 100), nextCursor: nullable(str(2048)) }),
};

const definition = { version: '0.1', source: 'workspace.default.orders', dimensions: [{ name: 'region', expr: 'region' }], measures: [{ name: 'total', expr: 'SUM(amount)' }] };
const yaml = 'version: 0.1\nsource: workspace.default.orders\ndimensions:\n  - name: region\n    expr: region\nmeasures:\n  - name: total\n    expr: SUM(amount)\n';
export const metricViewExamples = {
  MetricViewWindow: {order:'order_date',range:'trailing 7 day',semiadditive:'last'},
  MetricViewPartition: {include:['region'],outer_aggregate:'AVG'},
  MetricViewParameter: {name:'discount',data_type:'double',default:0.15},
  MetricViewDefinition: definition,
  MetricViewRequest: { metricId: 'sales', name: 'workspace.default.sales', definition },
  MetricViewPreviewRequest: { metricId: 'sales', yaml },
  MetricView: { ref: { tenantId: 'tenant-a', workspaceId: 'workspace-a', kind: 'metric_view', id: 'sales', version: '1' }, name: 'workspace.default.sales', definition, yaml, comment: null, revision: 1, publishedVersion: null, state: 'draft', ownerSubjectId: 'ana', createdAt: '2026-11-02T00:00:00Z', updatedAt: '2026-11-02T00:00:00Z' },
  MetricViewPage: { items: [], nextCursor: null },
};
export const metricViewRejected = Object.entries(metricViewExamples).map(([schema, data]) => ({ schema, name: `${schema}: campo desconhecido é recusado`, data: { ...data, unknown: true } }));
