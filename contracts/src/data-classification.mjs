// DAT-104: Data Classification (sensitivity column, auto-tagging and custom classifiers).
import { arr, bool, en, id, int, nullable, obj, ref, str, time } from './common.mjs';
const name = str(128);
const columnRef = obj({ catalog: name, schema: name, table: name, column: name });
const previewColumn = obj({ name, values: arr(str(128), 0, 10) });
const frameworks = arr(str(64), 0, 16);
const autoTagging = en('active', 'inactive', 'partially_active');
export const schemas = {
  DataClassificationConfigRequest: obj({ enabled: bool, scope: en('all', 'selected'), schemas: arr(name, 0, 1000), excludedSchemas: arr(name, 0, 1000) }, ['scope', 'schemas', 'excludedSchemas']),
  DataClassificationConfig: obj({ catalog: name, enabled: bool, scope: en('all', 'selected'), schemas: arr(name, 0, 1000), excludedSchemas: arr(name, 0, 1000), revision: int(0), updatedBy: nullable(id), updatedAt: nullable(time), lastScanAt: nullable(time), fullScanRequested: bool, scanInProgress: bool, scanStartedAt: nullable(time), estimatedMinutes: nullable(int(1, 600)) }),
  DataClassificationCatalog: obj({ catalog: name, enabled: bool, scope: en('all', 'selected'), canConfigure: bool, schemas: arr(name, 0, 1000), selectedSchemas: arr(name, 0, 1000), excludedSchemas: arr(name, 0, 1000) }),
  DataClassificationCatalogPage: obj({ items: arr(ref('DataClassificationCatalog'), 0, 1000) }),
  DataClassificationBatchRequest: obj({ catalogs: arr(obj({ catalog: name, enabled: bool }), 1, 200) }),
  DataClassificationResultRow: obj({ classKey: str(128), name: str(256), kind: en('builtin', 'custom'), region: str(128), frameworks, detectedColumns: int(), autoTagging, unmaskedUsers: nullable(int()) }),
  DataClassificationResultPage: obj({ items: arr(ref('DataClassificationResultRow'), 0, 1000), suspended: arr(obj({ id, name: str(256), reason: str(256) }), 0, 50), lastScanAt: nullable(time), enabledCatalogs: int(), tablesScanned: int(), scanState: en('not_started', 'in_progress', 'complete'), tablesScannedByDay: arr(obj({ day: str(10), count: int() }), 0, 31) }),
  DataClassificationDetection: obj({ id, catalog: name, schema: name, table: name, column: name, confidence: { type: 'number', minimum: 0, maximum: 1 }, firstDetectedAt: time, lastDetectedAt: time, excluded: bool, reviewStatus: nullable(en('tagged', 'excluded')), tagApplied: bool, samples: nullable(arr(str(256), 0, 5)) }),
  DataClassificationClassDetail: obj({
    classKey: str(128), name: str(256), kind: en('builtin', 'custom'), frameworks, autoTagging,
    columns: arr(ref('DataClassificationDetection'), 0, 1000), detectionsByDay: arr(obj({ day: str(10), count: int() }), 0, 400),
    userAccess: nullable(arr(obj({ subjectId: id, subjectKind: en('human', 'service', 'group'), unmasked: bool, lastReadAt: nullable(time), reads: int() }), 0, 1000)),
    policies: arr(obj({ id, name: str(256), securable: str(512) }), 0, 200),
  }),
  DataClassificationReviewRequest: obj({ status: nullable(en('tagged', 'excluded')) }),
  DataClassificationAutoTaggingRequest: obj({ catalog: nullable(name), state: en('default', 'active', 'inactive') }, ['catalog']),
  DataClassificationAutoTagging: obj({ classKey: str(128), catalog: nullable(name), state: en('default', 'active', 'inactive'), effective: en('active', 'inactive'), applied: int(), failed: int() }),
  DataClassificationScanRequest: obj({ catalog: name }, ['catalog']),
  DataClassificationScan: obj({ id, catalog: name, kind: en('incremental', 'full'), state: en('queued', 'running', 'succeeded', 'failed'), startedAt: nullable(time), finishedAt: nullable(time), tablesScanned: int(), errors: int(), errorMessages: arr(str(256), 0, 20) }),
  DataClassificationScanPage: obj({ items: arr(ref('DataClassificationScan'), 0, 200) }),
  DataClassifierRequest: obj({ tagKey: str(256), tagValue: str(256), description: str(2000), columns: arr(columnRef, 0, 10), createTag: bool, runFullScan: bool }, ['tagValue', 'description', 'columns', 'createTag', 'runFullScan']),
  DataClassifier: obj({
    id, tagKey: str(256), tagValue: nullable(str(256)), description: nullable(str(2000)), columns: arr(columnRef, 0, 10), summary: str(2000), previewColumns: arr(previewColumn, 0, 10),
    state: en('active', 'suspended'), suspendedReason: nullable(str(256)), detectedColumns: int(), revision: int(1), createdBy: id, createdByName: str(256), createdByEmail: nullable(str(256)), createdAt: time, updatedBy: id, updatedByName: str(256), updatedByEmail: nullable(str(256)), updatedAt: time,
  }),
  DataClassifierPage: obj({ items: arr(ref('DataClassifier'), 0, 50) }),
  DataClassifierPreview: obj({ pending: bool, summary: str(2000), previewColumns: arr(previewColumn, 0, 10), ruleValid: bool }),
  // DAT-248 (GOV-08): Compute for scans. computePoolId null = installation engine (any SQL warehouse ready that the scanner owner can use).
  DataClassificationSettings: obj({ computePoolId: nullable(id), computePoolName: nullable(str(256)), revision: int(0), updatedBy: nullable(id), updatedAt: nullable(time), canManage: bool }),
  DataClassificationSettingsRequest: obj({ computePoolId: nullable(id) }),
};
const t = '2026-10-28T00:00:00.000Z';
const detection = { id: 'det-1', catalog: 'lake', schema: 'raw', table: 'customers', column: 'cpf', confidence: 0.98, firstDetectedAt: t, lastDetectedAt: t, excluded: false, reviewStatus: null, tagApplied: true, samples: null };
const classifier = { id: 'clf-1', tagKey: 'pii', tagValue: 'employee_id', description: 'Código de funcionário', columns: [], summary: 'Detecta valores com formato EMP-9999.', previewColumns: [{ name: 'employee_id', values: ['EMP-1042'] }], state: 'active', suspendedReason: null, detectedColumns: 0, revision: 1, createdBy: 'ana', createdByName: 'ana@example.invalid', createdByEmail: 'ana@example.invalid', createdAt: t, updatedBy: 'ana', updatedByName: 'ana@example.invalid', updatedByEmail: 'ana@example.invalid', updatedAt: t };
const config = { catalog: 'lake', enabled: true, scope: 'all', schemas: [], excludedSchemas: [], revision: 1, updatedBy: 'ana', updatedAt: t, lastScanAt: null, fullScanRequested: true, scanInProgress: true, scanStartedAt: null, estimatedMinutes: 15 };
const scan = { id: 'scan-1', catalog: 'lake', kind: 'full', state: 'succeeded', startedAt: t, finishedAt: t, tablesScanned: 3, errors: 0, errorMessages: [] };
const row = { classKey: 'class.br_cpf', name: 'Brazilian individual taxpayer ID', kind: 'builtin', region: 'BR', frameworks: ['PII'], detectedColumns: 1, autoTagging: 'inactive', unmaskedUsers: null };
export const examples = {
  DataClassificationConfigRequest: { enabled: true, scope: 'all', schemas: [], excludedSchemas: [] }, DataClassificationConfig: config,
  DataClassificationCatalog: { catalog: 'lake', enabled: true, scope: 'all', canConfigure: true, schemas: ['raw'], selectedSchemas: [], excludedSchemas: [] }, DataClassificationCatalogPage: { items: [] },
  DataClassificationBatchRequest: { catalogs: [{ catalog: 'lake', enabled: true }] }, DataClassificationResultRow: row,
  DataClassificationResultPage: { items: [row], suspended: [], lastScanAt: null, enabledCatalogs: 1, tablesScanned: 3, scanState: 'complete', tablesScannedByDay: [{ day: '2026-10-28', count: 3 }] }, DataClassificationDetection: detection,
  DataClassificationClassDetail: { classKey: 'class.br_cpf', name: row.name, kind: 'builtin', frameworks: ['PII'], autoTagging: 'inactive', columns: [detection], detectionsByDay: [{ day: '2026-10-28', count: 1 }], userAccess: [], policies: [] },
  DataClassificationReviewRequest: { status: 'tagged' }, DataClassificationAutoTaggingRequest: { catalog: 'lake', state: 'active' }, DataClassificationAutoTagging: { classKey: 'class.br_cpf', catalog: 'lake', state: 'active', effective: 'active', applied: 1, failed: 0 },
  DataClassificationScanRequest: { catalog: 'lake' }, DataClassificationScan: scan, DataClassificationScanPage: { items: [scan] },
  DataClassifierRequest: { tagKey: 'pii', tagValue: 'employee_id', description: 'Código de funcionário', columns: [], createTag: false, runFullScan: false }, DataClassifier: classifier, DataClassifierPage: { items: [classifier] },
  DataClassifierPreview: { pending: false, summary: classifier.summary, previewColumns: classifier.previewColumns, ruleValid: true },
  DataClassificationSettings: { computePoolId: 'pool-1', computePoolName: 'Starter Warehouse', revision: 1, updatedBy: 'ana', updatedAt: t, canManage: true },
  DataClassificationSettingsRequest: { computePoolId: null },
};
export const rejected = [...Object.keys(schemas).filter(k => schemas[k].required.length).map(schema => ({ schema, name: schema + ': obrigatório', data: {} })), { schema: 'DataClassificationScanRequest', name: 'catálogo inválido', data: { catalog: 5 } }];
const g = 'dados';
export const endpoints = [
  ['get', '/v1/catalogs/{catalog}/data-classification', g, 'DataClassificationConfig'],
  ['put', '/v1/catalogs/{catalog}/data-classification', g, 'DataClassificationConfig', 'DataClassificationConfigRequest'],
  ['get', '/v1/data-classification/catalogs', g, 'DataClassificationCatalogPage'],
  ['post', '/v1/data-classification/catalogs', g, 'DataClassificationCatalogPage', 'DataClassificationBatchRequest'],
  ['get', '/v1/data-classification/results', g, 'DataClassificationResultPage'],
  ['get', '/v1/data-classification/results/{classKey}', g, 'DataClassificationClassDetail'],
  ['put', '/v1/data-classification/auto-tagging/{classKey}', g, 'DataClassificationAutoTagging', 'DataClassificationAutoTaggingRequest'],
  ['post', '/v1/data-classification/detections/{id}/exclude', g, 'DataClassificationDetection'],
  ['put', '/v1/data-classification/detections/{id}/review', g, 'DataClassificationDetection', 'DataClassificationReviewRequest'],
  ['post', '/v1/data-classification/scans', g, 'DataClassificationScan', 'DataClassificationScanRequest'],
  ['get', '/v1/data-classification/scans', g, 'DataClassificationScanPage'],
  ['get', '/v1/data-classification/classifiers', g, 'DataClassifierPage'],
  ['post', '/v1/data-classification/classifiers', g, 'DataClassifier', 'DataClassifierRequest'],
  ['get', '/v1/data-classification/classifiers/{id}', g, 'DataClassifier'],
  ['put', '/v1/data-classification/classifiers/{id}', g, 'DataClassifier', 'DataClassifierRequest'],
  ['delete', '/v1/data-classification/classifiers/{id}', g, 'DataClassifier'],
  ['post', '/v1/data-classification/classifiers/preview', g, 'DataClassifierPreview', 'DataClassifierRequest'],
  ['get', '/v1/data-classification/settings', g, 'DataClassificationSettings'],
  ['put', '/v1/data-classification/settings', g, 'DataClassificationSettings', 'DataClassificationSettingsRequest'],
];
export function decorateOperation(method, path, op) {
  if (!path.includes('data-classification')) return;
  const q = (n, schema) => { if (!op.parameters.some(p => p.name === n)) op.parameters.push({ name: n, in: 'query', schema }); };
  if (method === 'get' && path === '/v1/data-classification/results') { q('catalog', { type: 'string', maxLength: 128 }); q('framework', { type: 'string', maxLength: 64 }); }
  if (method === 'get' && path === '/v1/data-classification/results/{classKey}') q('catalog', { type: 'string', maxLength: 128 });
  if (method === 'get' && path === '/v1/data-classification/scans') { q('status', { type: 'string', enum: ['queued', 'running', 'succeeded', 'failed', 'error'] }); q('catalog', { type: 'string', maxLength: 128 }); }
  if (method === 'get' && path === '/v1/data-classification/classifiers') q('tag', { type: 'string', maxLength: 256 });
  const needsMatch = method === 'put' && (path.includes('{id}') || path.endsWith('/data-classification') || path.endsWith('/settings')) || method === 'delete';
  if (['put', 'post', 'delete'].includes(method)) for (const n of ['IdempotencyKey', ...(needsMatch ? ['IfMatch'] : [])]) if (!op.parameters.some(p => p.$ref?.endsWith('/' + n))) op.parameters.push({ $ref: '#/components/parameters/' + n });
}
