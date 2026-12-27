// DAT-248 AIM-01/04: Provides on feedback (Playground and Agents) and AI Gateway usage panel over system.ai.gateway_usage.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {ensureGatewayUsageDashboard, gatewayUsagePlan, gatewayUsageDoc, GATEWAY_DASHBOARD_TITLE} from '../src/services/gateway-usage-dashboard.js';

const src = p => readFileSync(new URL('../src/' + p, import.meta.url), 'utf8');

test('Provide feedback is wired to the shared feedback dialog', () => {
  for (const p of ['pages/playground.js', 'pages/agents-list.js']) assert.match(src(p), /data-a="fbOpen">\$\{phrase`Provide feedback /);
  for (const p of ['actions/playground-live.js', 'actions/document-agents-live.js']) assert.match(src(p), /fbOpen[\s\S]{0,120}catalogFeedbackOpen/);
});

test('usage dashboard reads only system.ai.gateway_usage and every widget has a query', () => {
  const plan = gatewayUsagePlan();
  assert.ok(plan.every(q => q.sql.includes('system.ai.gateway_usage')));
  const refs = Object.fromEntries(plan.map(q => [q.key, {id: q.key}]));
  const doc = gatewayUsageDoc(plan, refs);
  assert.equal(doc.title, GATEWAY_DASHBOARD_TITLE);
  assert.ok(doc.pages[0].widgets.filter(w => w.kind !== 'text').every(w => w.query));
});

test('a non-administrator (empty system-table list) never creates the dashboard', async () => {
  const calls = [];
  const deps = tables => ({tables: async () => tables, dashboards: {list: async () => (calls.push('list'), {items: []}), create: async () => (calls.push('create'), {value: {application: {ref: {id: 'd1'}}}})}, save: async () => (calls.push('save'), {body: {ref: {id: 'q'}}})});
  await assert.rejects(ensureGatewayUsageDashboard(deps([])), /administrators/);
  await assert.rejects(ensureGatewayUsageDashboard({...deps([]), tables: async () => { throw new Error('403'); }}), /administrators/);
  assert.deepEqual(calls, []);
  assert.equal(await ensureGatewayUsageDashboard(deps([{name: 'gateway_usage'}])), 'd1');
  assert.equal(calls.filter(c => c === 'save').length, 8);
});
