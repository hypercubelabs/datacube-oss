// DAT-124: Checkpoints (access with justification for sensitive data). Owner: Data (governance).
import { arr, bool, en, id, int, nullable, obj, ref, str, time } from './common.mjs';
const action = en('view', 'export');
const prompt = en('text', 'reasons');
const resKind = en('dataset', 'object-type');
export const schemas = {
  CheckpointRuleRequest: obj({ scopeKind: en('marking', 'dataset', 'object-type'), scopeId: str(400), action, promptType: prompt, reasons: arr(str(120), 0, 20), validityMinutes: int(1, 10080) }, ['reasons']),
  CheckpointRule: obj({ id, scopeKind: en('marking', 'dataset', 'object-type'), scopeId: str(400), scopeLabel: str(512), action, promptType: prompt, reasons: arr(str(120), 0, 20), validityMinutes: int(1, 10080), createdBy: str(256), createdAt: time }),
  CheckpointRulePage: obj({ items: arr(ref('CheckpointRule'), 0, 1000) }),
  CheckpointRequirement: obj({ required: bool, satisfied: bool, action, ruleId: nullable(id), promptType: nullable(prompt), reasons: arr(str(120), 0, 20), validityMinutes: nullable(int(1, 10080)), validUntil: nullable(time) }),
  CheckpointTargetRequest: obj({ kind: resKind, id: str(400), action }),
  JustificationRequest: obj({ kind: resKind, id: str(400), action, text: nullable(str(1000)), reason: nullable(str(120)) }, ['text', 'reason']),
  Justification: obj({ id, subjectKind: str(32), subjectId: str(256), resourceKind: resKind, resourceId: str(400), resourceLabel: str(512), action, ruleId: id, reason: str(1200), grantedAt: time, expiresAt: time, active: bool }),
  JustificationPage: obj({ items: arr(ref('Justification'), 0, 200), nextCursor: nullable(str(128)) }),
  CheckpointOk: obj({ ok: { const: true } }),
};
const rule = { id: 'ckp-1', scopeKind: 'marking', scopeId: 'mk-1', scopeLabel: 'Access level: Restricted', action: 'view', promptType: 'reasons', reasons: ['Contract review', 'Audit'], validityMinutes: 480, createdBy: 'admin', createdAt: '2026-10-30T12:00:00Z' };
const requirement = { required: true, satisfied: false, action: 'view', ruleId: 'ckp-1', promptType: 'reasons', reasons: ['Contract review', 'Audit'], validityMinutes: 480, validUntil: null };
const justification = { id: 'jst-1', subjectKind: 'human', subjectId: 'ana', resourceKind: 'dataset', resourceId: 'ds-1', resourceLabel: 'lake.raw.contracts', action: 'view', ruleId: 'ckp-1', reason: 'Contract review', grantedAt: '2026-10-30T12:00:00Z', expiresAt: '2026-10-30T20:00:00Z', active: true };
export const examples = {
  CheckpointRuleRequest: { scopeKind: 'marking', scopeId: 'mk-1', action: 'view', promptType: 'reasons', reasons: ['Contract review'], validityMinutes: 480 },
  CheckpointRule: rule, CheckpointRulePage: { items: [rule] }, CheckpointRequirement: requirement,
  CheckpointTargetRequest: { kind: 'dataset', id: 'ds-1', action: 'export' },
  JustificationRequest: { kind: 'dataset', id: 'ds-1', action: 'view', reason: 'Contract review' },
  Justification: justification, JustificationPage: { items: [justification], nextCursor: null }, CheckpointOk: { ok: true },
};
export const rejected = [
  ...Object.keys(schemas).filter(k => schemas[k].required.length).map(schema => ({ schema, name: schema + ': obrigatório', data: {} })),
  { schema: 'CheckpointRuleRequest', name: 'validade zero', data: { scopeKind: 'marking', scopeId: 'a', action: 'view', promptType: 'text', validityMinutes: 0 } },
  { schema: 'CheckpointTargetRequest', name: 'ação inválida', data: { kind: 'dataset', id: 'a', action: 'delete' } },
];
const g = 'dados';
export const endpoints = [
  ['get', '/v1/checkpoints/rules', g, 'CheckpointRulePage'],
  ['post', '/v1/checkpoints/rules', g, 'CheckpointRule', 'CheckpointRuleRequest'],
  ['delete', '/v1/checkpoints/rules/{id}', g, 'CheckpointOk'],
  ['get', '/v1/checkpoints/requirements/{kind}/{id}', g, 'CheckpointRequirement'],
  ['post', '/v1/checkpoints/justifications', g, 'Justification', 'JustificationRequest'],
  ['post', '/v1/checkpoints/access', g, 'CheckpointRequirement', 'CheckpointTargetRequest'],
  ['get', '/v1/checkpoints/justifications', g, 'JustificationPage'],
];
