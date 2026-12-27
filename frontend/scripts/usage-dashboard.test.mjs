// DAT-248 (ACC-20): Usage › Consumption (Legacy) and Setup dashboard. Bodies match with schemas v1.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {legacyRows, legacyCsv, usageDashboardPlan, usageDashboardDoc} from '../src/services/usage-dashboard.js';
import {draftBody} from '../src/services/dashboard-bodies.js';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict: false, allErrors: true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const ok = (name, body) => assert.ok(ajv.getSchema('datacube#/$defs/' + name)(body), JSON.stringify(ajv.getSchema('datacube#/$defs/' + name).errors));
const report = {from: '2026-11-01', to: '2026-11-02', days: [
  {date: '2026-11-01', queries: 12, queryMillis: 3400, computeHours: 1.5, jobRuns: 2, tessCalls: 3, tessInputTokens: 100, tessOutputTokens: 50, tessCostUsd: 0.0123},
  {date: '2026-11-02', queries: 0, queryMillis: 0, computeHours: 0, jobRuns: 0, tessCalls: 0, tessInputTokens: 0, tessOutputTokens: 0, tessCostUsd: null},
]};

test('ACC-20 Legacy: one line per day and measured, from the youngest to the oldest; unmeasured cost does not turn zero; filter and CSV', () => {
  const rows = legacyRows(report);
  assert.equal(rows[0].date, '2026-11-02');
  assert.equal(rows.length, 7 + 6);
  assert.ok(!rows.some(r => r.date === '2026-11-02' && r.measure === 'tessCostUsd'));
  assert.deepEqual(legacyRows(report, 'tessTokens').map(r => r.quantity), [0, 150]);
  const csv = legacyCsv(legacyRows(report, 'queries'));
  assert.equal(csv, 'date,measure,quantity,unit\r\n2026-11-02,Queries,0,queries\r\n2026-11-01,Queries,12,queries\r\n');
});

test('ACC-20 Setup dashboard: queries and dashboard match the contract; invalid dates and numbers are refused', () => {
  const plan = usageDashboardPlan(report);
  assert.ok(plan.length >= 6 && plan.every(q => q.sql.startsWith('WITH usage AS (SELECT * FROM (VALUES ') && !/;/.test(q.sql)));
  assert.match(plan[0].sql, /DATE '2026-11-01', 12, 3.4, 1.5, 2, 3, 150, 0.0123\)/);
  assert.match(plan[0].sql, /CAST\(NULL AS DOUBLE\)/);
  const refs = Object.fromEntries(plan.map(q => [q.key, {tenantId: 't', workspaceId: 'w', kind: 'query', id: 'usage-' + q.key, version: '1'}]));
  const doc = usageDashboardDoc(report, plan, refs, '2026-11-10T00:00:00Z');
  ok('DashboardDraftRequest', draftBody(doc));
  assert.match(doc.pages[0].widgets[0].markdown, /snapshot/);
  assert.throws(() => usageDashboardPlan({days: [{...report.days[0], date: "2026-11-01'); DROP"}]}));
  assert.throws(() => usageDashboardPlan({days: [{...report.days[0], queries: 'x'}]}));
  assert.throws(() => usageDashboardPlan({days: []}));
});

test('cost counter of the dashboard for use comes out with 2 houses', () => {
  const plan = usageDashboardPlan(report);
  assert.match(plan.find(q => q.key === 'tess_cost').sql, /round\(sum\(tess_cost_usd\), 2\)/);
});
