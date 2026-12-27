// DAT-103: Data Quality Monitoring as in reference. Anomaly detection by schema (freshness, completeness, percentage null, slices),
// incidents, overview, batch health and screening monitor (Create monitor). Owner: data group.
import { arr, bool, en, id, int, nullable, obj, ref, str, time } from './common.mjs';
const name = { type: 'string', pattern: '^[a-z0-9][a-z0-9_]{0,62}$' };
const catalogName = { type: 'string', pattern: '^(?:[a-z0-9][a-z0-9_]{0,62}|cat:[a-f0-9]{32})$' };
const fullName = str(300);
const status = en('healthy', 'unhealthy', 'training', 'error', 'excluded', 'not_enabled');
const reason = en('freshness', 'completeness', 'percent_null');
const impact = en('high', 'medium', 'low');
const recipient = obj({ kind: en('user', 'destination'), id });
const monitorFields = {
  anomalyDetection: bool,
  slices: { ...arr(str(128), 0, 3), uniqueItems: true },
  alertsEnabled: bool,
  recipients: arr(recipient, 0, 50),
  excludedTables: { ...arr(name, 0, 1000), uniqueItems: true },
};
const rootCause = nullable(obj({ kind: en('job', 'table'), id: str(128), name: str(300), detail: str(500) }));
const point = obj({ at: time, observed: nullable({ type: 'number' }), expectedLow: nullable({ type: 'number' }), expectedHigh: nullable({ type: 'number' }) });
const check = obj({
  kind: en('freshness', 'completeness', 'percent_null'),
  status: en('healthy', 'unhealthy', 'training', 'error'),
  summary: str(500),
  lastValue: nullable({ type: 'number' }),
  expectedLow: nullable({ type: 'number' }),
  expectedHigh: nullable({ type: 'number' }),
  unit: en('minutes', 'rows', 'percent'),
  column: nullable(str(128)),
  slice: nullable(obj({ column: str(128), value: str(256) })),
  series: arr(point, 0, 400),
});
const granularity = en('5 minutes', '30 minutes', '1 hour', '1 day', '1 week', '2 weeks', '3 weeks', '4 weeks', '1 month', '1 year');
const customMetric = obj({ name: str(128), type: en('aggregate', 'derived', 'drift'), inputColumns: arr(str(128), 0, 50), outputType: str(64), definition: str(2000) });
const profileFields = {
  profileType: en('time_series', 'snapshot', 'inference'),
  granularities: { ...arr(granularity, 0, 10), uniqueItems: true },
  timestampColumn: nullable(str(128)),
  inference: nullable(obj({ problemType: en('classification', 'regression'), predictionColumn: str(128), labelColumn: nullable(str(128)), modelIdColumn: str(128) })),
  schedule: obj({ mode: en('manual', 'scheduled'), cron: nullable(str(120)), timezone: str(64) }),
  failureEmails: { ...arr({ type: 'string', format: 'email', maxLength: 254 }, 0, 50), uniqueItems: true },
  metricsSchema: str(300),
  assetsDirectory: nullable(str(1024)),
  baselineTable: nullable(str(300)),
  slicingExpressions: arr(str(1000), 0, 20),
  customMetrics: arr(customMetric, 0, 50),
};
const refresh = obj({ id, state: en('pending', 'running', 'succeeded', 'failed'), trigger: en('manual', 'scheduled', 'create'), startedAt: time, finishedAt: nullable(time), error: nullable(str(500)) });
export const schemas = {
  QualityRecipient: recipient,
  QualitySchemaMonitorRequest: obj(monitorFields),
  QualitySchemaMonitor: obj({ catalog: catalogName, schema: name, enabled: bool, ...monitorFields, revision: int(0), createdBy: nullable(id), updatedBy: nullable(id), updatedAt: nullable(time) }),
  QualitySchemaSummary: obj({ catalog: catalogName, schema: name, enabled: bool, revision: int(0), monitoredTables: int(0), unhealthyTables: int(0) }),
  QualitySchemaSummaryPage: obj({ items: arr(ref('QualitySchemaSummary'), 0, 500) }),
  QualityBatchRequest: obj({ schemas: { ...arr(name, 1, 50), uniqueItems: true }, config: ref('QualitySchemaMonitorRequest') }),
  QualityBatchResult: obj({ items: arr(ref('QualitySchemaMonitor'), 0, 50) }),
  QualityTableHealth: obj({ table: fullName, tableId: nullable(id), status, reasons: arr(reason, 0, 3), lastScannedAt: nullable(time), firstDetectedAt: nullable(time) }),
  QualityHealthRequest: obj({ tables: { ...arr(fullName, 1, 200), uniqueItems: true } }),
  QualityHealthResponse: obj({ items: arr(ref('QualityTableHealth'), 0, 200) }),
  QualityIncident: obj({
    tableId: id, table: fullName, catalog: catalogName, schema: name, name,
    status: en('unhealthy', 'healthy', 'error'),
    firstDetectedAt: nullable(time), lastScannedAt: nullable(time),
    reasons: arr(reason, 0, 3), rootCause, impact, downstreamTables: int(0), downstreamQueries: int(0),
    scanFrequency: int(0), assignedTo: nullable(id), assignedUntil: nullable(time),
    resolution: nullable(en('auto_resolved', 'not_an_issue')), resolvedAt: nullable(time),
    errorState: nullable(str(200)), errorDetails: nullable(str(1000)),
  }),
  QualityIncidentPage: obj({ items: arr(ref('QualityIncident'), 0, 1000) }),
  QualityCatalogHealth: obj({ catalog: catalogName, owner: nullable(id), monitoredTables: int(0), criticalUnhealthy: int(0), healthyPercent: nullable(int(0, 100)) }),
  QualityOverview: obj({
    healthyPercent: nullable(int(0, 100)), healthyTables: int(0), unhealthyTables: int(0), errorTables: int(0), trainingTables: int(0), monitoredTables: int(0),
    monitoredSchemas: int(0), totalSchemas: int(0), totalTables: int(0),
    catalogs: arr(ref('QualityCatalogHealth'), 0, 500), schemas: arr(str(128), 0, 500),
  }),
  QualityTableDetail: obj({
    table: fullName, tableId: id, status, scannedAt: nullable(time), checks: arr(check, 0, 200), rootCause,
    monitoredBySchema: bool, profile: nullable(ref('QualityProfileMonitor')), canEnable: bool,
  }),
  QualityProfileMonitorRequest: obj(profileFields),
  QualityProfileMonitor: obj({ table: fullName, tableId: id, ...profileFields, revision: int(1), createdBy: id, createdAt: time, updatedAt: time, profileMetricsTable: nullable(str(300)), driftMetricsTable: nullable(str(300)), lastRefresh: nullable(refresh), nextRefreshAt: nullable(time), cdfWarning: bool }),
  QualityProfileRefresh: refresh,
  QualityProfileRefreshPage: obj({ items: arr(ref('QualityProfileRefresh'), 0, 100) }),
  QualityProfileMetric: obj({ window: nullable(time), granularity: nullable(granularity), column: nullable(str(128)), slice: nullable(str(256)), metric: str(128), value: nullable({ type: 'number' }), text: nullable(str(1000)) }),
  QualityProfileMetrics: obj({ kind: en('profile', 'drift'), refresh: nullable(id), items: arr(ref('QualityProfileMetric'), 0, 5000), publishedTable: nullable(str(300)) }),
  JobOutputTable: obj({ table: fullName, tableId: nullable(id), catalog: catalogName, schema: name, name, monitored: bool }),
  JobOutputTables: obj({ items: arr(ref('JobOutputTable'), 0, 500) }),
};
export const examples = {
  QualityRecipient: { kind: 'user', id: 'ana' },
  QualitySchemaMonitorRequest: { anomalyDetection: true, slices: ['region'], alertsEnabled: true, recipients: [{ kind: 'user', id: 'ana' }], excludedTables: [] },
  QualitySchemaMonitor: { catalog: 'workspace', schema: 'default', enabled: true, anomalyDetection: true, slices: ['region'], alertsEnabled: true, recipients: [{ kind: 'user', id: 'ana' }], excludedTables: [], revision: 1, createdBy: 'ana', updatedBy: 'ana', updatedAt: '2026-10-28T00:00:00.000Z' },
  QualitySchemaSummary: { catalog: 'workspace', schema: 'default', enabled: true, revision: 1, monitoredTables: 3, unhealthyTables: 0 },
  QualitySchemaSummaryPage: { items: [] },
  QualityBatchRequest: { schemas: ['default'], config: { anomalyDetection: true, slices: [], alertsEnabled: false, recipients: [], excludedTables: [] } },
  QualityBatchResult: { items: [] },
  QualityTableHealth: { table: 'workspace.default.orders', tableId: 'tbl:1', status: 'training', reasons: [], lastScannedAt: '2026-10-28T00:00:00.000Z', firstDetectedAt: null },
  QualityHealthRequest: { tables: ['workspace.default.orders'] },
  QualityHealthResponse: { items: [] },
  QualityIncident: { tableId: 'tbl:1', table: 'workspace.default.orders', catalog: 'workspace', schema: 'default', name: 'orders', status: 'unhealthy', firstDetectedAt: '2026-10-28T00:00:00.000Z', lastScannedAt: '2026-10-28T01:00:00.000Z', reasons: ['freshness'], rootCause: null, impact: 'low', downstreamTables: 0, downstreamQueries: 0, scanFrequency: 7, assignedTo: null, assignedUntil: null, resolution: null, resolvedAt: null, errorState: null, errorDetails: null },
  QualityIncidentPage: { items: [] },
  QualityCatalogHealth: { catalog: 'workspace', owner: 'ana', monitoredTables: 3, criticalUnhealthy: 0, healthyPercent: 100 },
  QualityOverview: { healthyPercent: 100, healthyTables: 3, unhealthyTables: 0, errorTables: 0, trainingTables: 0, monitoredTables: 3, monitoredSchemas: 1, totalSchemas: 1, totalTables: 3, catalogs: [], schemas: ['default'] },
  QualityTableDetail: { table: 'workspace.default.orders', tableId: 'tbl:1', status: 'training', scannedAt: null, checks: [], rootCause: null, monitoredBySchema: true, profile: null, canEnable: true },
  QualityProfileMonitorRequest: { profileType: 'snapshot', granularities: [], timestampColumn: null, inference: null, schedule: { mode: 'manual', cron: null, timezone: 'UTC' }, failureEmails: [], metricsSchema: 'workspace.default', assetsDirectory: null, baselineTable: null, slicingExpressions: [], customMetrics: [] },
  QualityProfileMonitor: { table: 'workspace.default.orders', tableId: 'tbl:1', profileType: 'snapshot', granularities: [], timestampColumn: null, inference: null, schedule: { mode: 'manual', cron: null, timezone: 'UTC' }, failureEmails: [], metricsSchema: 'workspace.default', assetsDirectory: null, baselineTable: null, slicingExpressions: [], customMetrics: [], revision: 1, createdBy: 'ana', createdAt: '2026-10-28T00:00:00.000Z', updatedAt: '2026-10-28T00:00:00.000Z', profileMetricsTable: null, driftMetricsTable: null, lastRefresh: null, nextRefreshAt: null, cdfWarning: true },
  QualityProfileRefresh: { id: 'refresh-1', state: 'pending', trigger: 'manual', startedAt: '2026-10-28T00:00:00.000Z', finishedAt: null, error: null },
  QualityProfileRefreshPage: { items: [] },
  QualityProfileMetric: { window: null, granularity: null, column: 'amount', slice: null, metric: 'null_count', value: 0, text: null },
  QualityProfileMetrics: { kind: 'profile', refresh: null, items: [], publishedTable: null },
  JobOutputTable: { table: 'workspace.default.orders', tableId: 'tbl:1', catalog: 'workspace', schema: 'default', name: 'orders', monitored: false },
  JobOutputTables: { items: [] },
};
export const rejected = [
  ...Object.keys(schemas).map(schema => ({ schema, name: `${schema}: obrigatório`, data: {} })),
  { schema: 'QualitySchemaMonitorRequest', name: 'mais de três fatias', data: { ...examples.QualitySchemaMonitorRequest, slices: ['a', 'b', 'c', 'd'] } },
  { schema: 'QualityBatchRequest', name: 'mais de 50 schemas', data: { ...examples.QualityBatchRequest, schemas: Array.from({ length: 51 }, (_, n) => `s${n}`) } },
  { schema: 'QualityHealthRequest', name: 'lista vazia', data: { tables: [] } },
  { schema: 'QualityProfileMonitorRequest', name: 'granularidade inválida', data: { ...examples.QualityProfileMonitorRequest, granularities: ['2 days'] } },
];
export const endpoints = [
  ['get', '/v1/data-quality/schemas/{fullName}', 'dados', 'QualitySchemaMonitor'],
  ['put', '/v1/data-quality/schemas/{fullName}', 'dados', 'QualitySchemaMonitor', 'QualitySchemaMonitorRequest'],
  ['delete', '/v1/data-quality/schemas/{fullName}', 'dados', 'QualitySchemaMonitor'],
  ['get', '/v1/data-quality/catalogs/{catalog}/schemas', 'dados', 'QualitySchemaSummaryPage'],
  ['put', '/v1/data-quality/catalogs/{catalog}/schemas', 'dados', 'QualityBatchResult', 'QualityBatchRequest'],
  ['get', '/v1/data-quality/overview', 'dados', 'QualityOverview'],
  ['get', '/v1/data-quality/incidents', 'dados', 'QualityIncidentPage'],
  ['get', '/v1/data-quality/incidents/resolved', 'dados', 'QualityIncidentPage'],
  ['post', '/v1/data-quality/incidents/{tableId}:assign', 'dados', 'QualityIncident'],
  ['post', '/v1/data-quality/incidents/{tableId}:dismiss', 'dados', 'QualityIncident'],
  ['get', '/v1/data-quality/tables/{fullName}', 'dados', 'QualityTableDetail'],
  ['post', '/v1/data-quality/health', 'dados', 'QualityHealthResponse', 'QualityHealthRequest'],
  ['get', '/v1/data-quality/tables/{fullName}/monitor', 'dados', 'QualityProfileMonitor'],
  ['post', '/v1/data-quality/tables/{fullName}/monitor', 'dados', 'QualityProfileMonitor', 'QualityProfileMonitorRequest'],
  ['put', '/v1/data-quality/tables/{fullName}/monitor', 'dados', 'QualityProfileMonitor', 'QualityProfileMonitorRequest'],
  ['delete', '/v1/data-quality/tables/{fullName}/monitor', 'dados', 'QualityProfileMonitor'],
  ['post', '/v1/data-quality/tables/{fullName}/monitor/refreshes', 'dados', 'QualityProfileRefresh'],
  ['get', '/v1/data-quality/tables/{fullName}/monitor/refreshes', 'dados', 'QualityProfileRefreshPage'],
  ['get', '/v1/data-quality/tables/{fullName}/monitor/metrics', 'dados', 'QualityProfileMetrics'],
  ['get', '/v1/jobs/{id}/output-tables', 'dados', 'JobOutputTables'],
];
export function decorateOperation(method, path, operation) {
  if (!path.startsWith('/v1/data-quality/') && !path.endsWith('/output-tables')) return;
  const add = (...names) => { for (const n of names) if (!operation.parameters.some(p => p.$ref?.endsWith('/' + n))) operation.parameters.push({ $ref: '#/components/parameters/' + n }); };
  const q = (n, schema, required = false) => operation.parameters.push({ name: n, in: 'query', required, schema });
  if (method !== 'get') add('IdempotencyKey');
  if (['put', 'delete'].includes(method) && !path.includes('/catalogs/') && !path.endsWith('/refreshes')) add('IfMatch');
  if (path === '/v1/data-quality/overview') { q('catalog', catalogName); q('schema', name); }
  if (path.startsWith('/v1/data-quality/incidents') && method === 'get') { q('catalog', catalogName); q('schema', name); if (!path.endsWith('/resolved')) q('status', en('unhealthy', 'healthy', 'error')); }
  if (path.endsWith('/metrics')) { q('kind', en('profile', 'drift')); q('refresh', id); }
  if (path === '/v1/data-quality/schemas/{fullName}') operation.description = 'fullName = catalog.schema. GET without monitor returns enabled=false and ETag "0"; the first PUT uses If-Match "0". DELETE deletes the configuration and all results (irreversible).';
}
