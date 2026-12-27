const query = { tenantId: 'tenant-fixture', workspaceId: 'workspace-fixture', kind: 'query', id: 'sample-alert-alert-1', version: '1' };
const time = '2026-10-23T12:00:00Z';
export function alertFixtures(e, reject) {
  e.AlertCondition = { column: 'n', operator: '>', value: { type: 'integer', value: '10' } };
  e.AlertSchedule = { intervalSeconds: 300, startAt: time };
  e.AlertRequest = { name: 'Pedidos', sql: 'SELECT count(*) AS n FROM pedidos', context: { catalog: 'workspace', schema: 'default' }, condition: e.AlertCondition, schedule: e.AlertSchedule, parameters: {}, budget: e.Budget };
  e.AlertPreviewRequest = { sql: 'SELECT count(*) AS n FROM pedidos', context: { catalog: 'workspace', schema: 'default' } };
  e.AlertCommand = {};
  const { context: _context, ...spec } = e.AlertRequest;
  e.Alert = { ...spec, query, ref: { ...query, kind: 'automation', id: 'alert-1' }, kind: 'alert', ownerSubjectId: 'ana', state: 'enabled', status: null, revision: 1, nextEvaluationAt: time, createdAt: time };
  e.AlertHistory = { id: 'eval-1', alertId: 'alert-1', scheduledAt: time, finishedAt: time, run: { ...query, kind: 'run', id: 'run-1' }, status: 'triggered', errorCode: null, notification: { channel: 'product', recordedAt: time } };
  e.AlertNotification = { frequency: 'at_most', retriggerSeconds: 3600, notifyOnOk: true, destinations: ['dest-1'], template: { subject: '{{ALERT_NAME}} is {{ALERT_STATUS}}', body: 'Value {{QUERY_RESULT_VALUE}}' } };
  e.AlertUpdate = { condition: { column: 'n', operator: 'is_null', value: null }, emptyResultState: 'triggered', warehouseId: null };
  e.AlertConditionTest = { run: 'run-1', condition: { column: 'n', operator: '>', value: null, aggregation: 'avg', threshold: { column: 'limite', aggregation: 'max' } }, emptyResultState: 'error' };
  e.AlertConditionResult = { status: 'triggered', value: { type: 'decimal', value: '12.5' }, threshold: { type: 'integer', value: '10' }, rows: 4, errorCode: null };
  e.AlertVersion = { version: 2, alertId: 'alert-1', name: 'Pedidos', sql: 'SELECT count(*) AS n FROM pedidos', query, condition: e.AlertCondition, schedule: e.AlertSchedule, parameters: {}, parameterSchema: null, emptyResultState: 'error', notification: { frequency: 'once', notifyOnOk: false, destinations: [] }, warehouseId: null, runAs: 'ana', savedBy: 'ana', savedAt: time };
  e.AlertVersionPage = { items: [e.AlertVersion], nextCursor: null };
  e.AlertPage = { items: [e.Alert], nextCursor: null };
  e.AlertHistoryPage = { items: [e.AlertHistory], nextCursor: null };
  for (const schema of ['AlertCondition', 'AlertSchedule', 'AlertRequest', 'AlertPreviewRequest', 'AlertCommand', 'Alert', 'AlertHistory', 'AlertPage', 'AlertHistoryPage', 'AlertNotification', 'AlertUpdate', 'AlertConditionTest', 'AlertConditionResult', 'AlertVersion', 'AlertVersionPage']) reject(schema, `${schema}: recusa identidade no corpo`, v => v.subjectId = 'intruso');
  reject('AlertRequest', 'O SQL é do alerta: o pedido não escolhe consulta salva', v => v.query = query);
  reject('Alert', 'Alerta exige versão fixa', v => v.query.version = 'current');
  reject('AlertUpdate', 'Edição vazia', v => { for (const k of Object.keys(v)) delete v[k]; });
  reject('AlertCondition', 'Agregação fora da lista', v => v.aggregation = 'p99');
  reject('AlertNotification', 'Destino repetido', v => v.destinations = ['d', 'd']);
}
