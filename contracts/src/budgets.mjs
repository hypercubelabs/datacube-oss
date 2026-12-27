// Account Console › Usage › Budgets (concept budget), as in the reference: name and up to four monthly limits in dollar,
// each with the e-mails warned when the month's spending passes from it. Just warns; does not block.
// The cost of the Tess is reported by the provider in the current month (UTC), calculated in the reading; it is not recorded.
import { arr, id, int, nullable, obj, ref, str, time } from './common.mjs';
const etag = { type: 'string', pattern: '^"[a-f0-9]{64}"$' };
const email = { type: 'string', format: 'email', maxLength: 254 };
const usd = { type: 'string', pattern: '^(0|[1-9][0-9]{0,8})(\\.[0-9]{1,2})?$', maxLength: 12, description: 'US dollars with up to two decimal places.' };
const month = { type: 'string', pattern: '^[0-9]{4}-[0-9]{2}$' };
const date = { type: 'string', pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' };
const name = { ...str(200), pattern: '^[^\\u0000-\\u001f\\u007f]+$' };
export const schemas = {
  UsageBudgetThreshold: obj({ amountUsd: usd, emails: arr(email, 0, 50) }),
  UsageBudgetRequest: obj({ name, thresholds: arr(ref('UsageBudgetThreshold'), 1, 4) }),
  UsageBudgetSpendDay: obj({ date, spentUsd: { type: 'number', minimum: 0 } }),
  UsageBudget: obj({ id, name: str(200), thresholds: arr(ref('UsageBudgetThreshold'), 1, 4), month, spentUsd: { type: 'number', minimum: 0 }, measured: { type: 'boolean' }, daily: arr(ref('UsageBudgetSpendDay'), 0, 31), createdBy: id, createdAt: time, updatedAt: time, revision: int(1), etag }),
  UsageBudgetPage: obj({ items: arr(ref('UsageBudget'), 0, 1000), nextCursor: nullable(str(2048)) }),
};
const tag = '"' + 'b'.repeat(64) + '"';
const budget = { id: 'budget-a', name: 'Tess do mês', thresholds: [{ amountUsd: '50', emails: ['finance@example.invalid'] }, { amountUsd: '100.00', emails: [] }], month: '2026-11', spentUsd: 12.5, measured: true, daily: [{ date: '2026-11-01', spentUsd: 12.5 }], createdBy: 'admin-a', createdAt: '2026-11-01T12:00:00.000Z', updatedAt: '2026-11-01T12:00:00.000Z', revision: 1, etag: tag };
export const examples = { UsageBudgetThreshold: budget.thresholds[0], UsageBudgetRequest: { name: budget.name, thresholds: budget.thresholds }, UsageBudgetSpendDay: budget.daily[0], UsageBudget: budget, UsageBudgetPage: { items: [budget], nextCursor: null } };
export const rejected = [
  ...Object.keys(schemas).map(schema => ({ name: schema + ' recusa objeto vazio', schema, data: {} })),
  { name: 'UsageBudgetRequest recusa mais de quatro limites', schema: 'UsageBudgetRequest', data: { name: 'x', thresholds: [1, 2, 3, 4, 5].map(n => ({ amountUsd: String(n), emails: [] })) } },
  { name: 'UsageBudgetThreshold recusa valor com três casas', schema: 'UsageBudgetThreshold', data: { amountUsd: '1.234', emails: [] } },
];
export const endpoints = [
  ['get', '/v1/budgets', 'operacao', 'UsageBudgetPage'],
  ['post', '/v1/budgets', 'operacao', 'UsageBudget', 'UsageBudgetRequest'],
  ['get', '/v1/budgets/{id}', 'operacao', 'UsageBudget'],
  ['put', '/v1/budgets/{id}', 'operacao', 'UsageBudget', 'UsageBudgetRequest'],
  ['delete', '/v1/budgets/{id}', 'operacao', 'UsageBudget'],
];
export function decorateOperation(method, path, operation) {
  if (!path.startsWith('/v1/budgets')) return;
  operation.description = 'Workspace administrator only (the rest receive 404). The expense is the cost of Tess informed by the provider in the current month (UTC). Each limit warns once a month, by e-mail, by the SMTP destination of workspace.';
  operation.parameters = (operation.parameters ?? []).filter(p => !['#/components/parameters/IfMatch', '#/components/parameters/IdempotencyKey'].includes(p.$ref));
  if (method !== 'get') operation.parameters.push({ $ref: '#/components/parameters/IdempotencyKey' });
  if (['put', 'delete'].includes(method)) operation.parameters.push({ $ref: '#/components/parameters/IfMatch' });
}
