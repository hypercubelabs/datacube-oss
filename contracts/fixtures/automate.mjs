const time = '2026-10-30T12:00:00Z';
export function automateFixtures(e, reject) {
  e.AutomationValueSource = { object: true };
  e.AutomationSchedule = { intervalSeconds: 300, startAt: time };
  e.AutomationFilter = { property: 'relative_humidity', operator: 'gt', value: { type: 'decimal', value: '70' } };
  e.AutomationCondition = { kind: 'objects', typeId: 'climate_reading', filters: [e.AutomationFilter], trigger: 'entered', evaluateEverySeconds: 60 };
  e.AutomationEffect = { kind: 'action', actionId: 'inspect-item', parameters: { reading: { object: true }, note: { static: { type: 'string', value: 'High humidity' } } } };
  e.ObjectAutomationRequest = { name: 'High humidity: propose inspection', condition: e.AutomationCondition, effects: [e.AutomationEffect, { kind: 'notification', destinationId: 'destination-1', label: 'Notify conservation' }], maxExecutionsPerDay: 50 };
  e.AutomationCommand = {};
  e.ObjectAutomation = { ...e.ObjectAutomationRequest, ref: { tenantId: 'tenant-fixture', workspaceId: 'workspace-fixture', kind: 'automation', id: 'automation-1', version: '1' }, ownerSubjectId: 'ana', state: 'enabled', status: null, revision: 1, nextEvaluationAt: time, lastRunAt: null, createdAt: time };
  e.ObjectAutomationPage = { items: [e.ObjectAutomation], nextCursor: null };
  e.AutomationEffectResult = { index: 0, kind: 'action', state: 'proposed', summary: 'Proposed Action "inspect-item" for approval.', proposalId: 'proposal-1', executionId: null, deliveryId: null };
  e.AutomationRun = { id: 'run-1', automationId: 'automation-1', scheduledAt: time, startedAt: time, finishedAt: time, trigger: { kind: 'object', object: { typeId: 'climate_reading', objectId: 'climate_reading:R-8', revision: 2 } }, status: 'succeeded', errorCode: null, effects: [e.AutomationEffectResult] };
  e.AutomationRunPage = { items: [e.AutomationRun], nextCursor: null };
  for (const schema of ['AutomationValueSource', 'AutomationSchedule', 'AutomationFilter', 'AutomationCondition', 'AutomationEffect', 'AutomationCommand', 'AutomationEffectResult', 'ObjectAutomationPage', 'AutomationRunPage', 'ObjectAutomationRequest', 'ObjectAutomation', 'AutomationRun']) reject(schema, `${schema}: recusa identidade no corpo`, v => { v.subjectId = 'intruso'; });
  reject('ObjectAutomationRequest', 'Automate exige ao menos um efeito', v => { v.effects = []; });
  reject('ObjectAutomationRequest', 'Automate limita a três efeitos', v => { v.effects = [v.effects[0], v.effects[0], v.effects[0], v.effects[0]]; });
  reject('AutomationEffect', 'Function exige versão fixada', v => { v.kind = 'function'; v.functionId = 'fn'; v.version = 'current'; v.arguments = {}; delete v.actionId; delete v.parameters; });
  reject('AutomationCondition', 'Condição por objetos exige frequência de avaliação', v => { delete v.evaluateEverySeconds; });
  reject('AutomationSchedule', 'Intervalo mínimo de 60 segundos', v => { v.intervalSeconds = 30; });
}
