// DAT-263: screen patterns equal to those of the reference. Checks what goes to the server (Query History with all filters by API,
// Queries with Relevance, Name, Modified and Created at orders) against the v1 contract, and the design of the Query History list.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {historyPath, historyRow, setAlertNames, statusesOf, PAGE_SIZE} from '../src/services/query-history.js';
import {queryHistoryView} from '../src/components/query-history.js';
import {querySorts} from '../src/pages/queries.js';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const openapi = JSON.parse(readFileSync(new URL('../../contracts/v1/openapi.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict: false, allErrors: true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const check = name => ajv.getSchema('datacube#/$defs/' + name);
const parameters = path => Object.fromEntries((openapi.paths[path].get.parameters || []).map(p => p.$ref ? openapi.components.parameters[p.$ref.split('/').pop()] : p).map(p => [p.name, p.schema]));
const params = path => Object.fromEntries(new URL(path, 'http://x').searchParams);

test('Query History opens on the person\'s own runs and sends every filter and the Duration sort to the server', () => {
  const from = '2026-10-26T12:00:00.000Z';
  assert.deepEqual(params(historyPath({user: 'me', from})), {limit: String(PAGE_SIZE), user: 'me', from});
  const all = params(historyPath({user: '', from, statuses: ['Failed', 'Queued'], computeIds: ['pool-a', 'pool-b'], durationMin: 1000, statementTypes: ['SELECT', 'INSERT'], sources: ['alert'], query: ' run-1 ', sort: 'duration', direction: 'ascending', cursor: 'qh1.abc'}));
  assert.deepEqual(all, {limit: String(PAGE_SIZE), cursor: 'qh1.abc', user: 'all', from, statuses: statusesOf(['Failed', 'Queued']).join(','), compute: 'pool-a,pool-b', durationMin: '1001', statementTypes: 'SELECT,INSERT', sources: 'alert', statementId: 'run-1', sort: 'duration', direction: 'asc'});
  assert.deepEqual(statusesOf(['Failed']), ['failed', 'expired']);
  assert.equal(params(historyPath({durationMin: 0.5})).durationMin, '1', '"greater than" 0.5 ms keeps runs of 1 ms or more');
  assert.equal(params(historyPath({sort: 'startedAt', direction: 'ascending'})).sort, undefined, 'Started at is the server default order');
  const declared = parameters('/v1/query-history');
  for (const [name, value] of Object.entries(all)) {
    assert.ok(declared[name], `${name} is declared in the contract`);
    if (declared[name].enum) assert.ok(value.split(',').every(v => declared[name].enum.includes(v)) || declared[name].enum.includes(value), `${name}=${value}`);
  }
});

test('Source and Compute are links to the saved query, the alert and the SQL warehouse when Datacube has them', () => {
  const ref = (kind, id) => ({tenantId: 't', workspaceId: 'w', kind, id, version: '1'});
  const item = {run: ref('run', 'run-1'), query: ref('query', 'q-1'), subjectId: 'ana', status: 'succeeded', sql: 'select 1', createdAt: '2026-11-01T12:58:25.000Z', startedAt: '2026-11-01T12:58:26.000Z', finishedAt: '2026-11-01T12:58:27.000Z', durationMs: 1000, queueDurationMs: 1000, compileDurationMs: null, executionDurationMs: null, resultReadDurationMs: null, rowsRead: null, bytesRead: null, rowCount: 1, error: null, from_result_cache: false, cache_origin_statement_id: 'run-1', queryName: 'Pedidos', computePoolId: 'sql-default', statementType: 'SELECT', source: 'query'};
  assert.ok(check('QueryHistoryItem')(item), JSON.stringify(check('QueryHistoryItem').errors));
  const row = historyRow(item);
  assert.deepEqual([row.source, row.sourceHref, row.statementType], ['Pedidos', '#/editor?id=q-1', 'SELECT']);
  assert.deepEqual([row.computeId, row.computeName, row.computeHref], ['sql-default', 'sql-default', null], 'a pool the person does not see in Compute stays plain text');
  setAlertNames([{id: 'alert-9', name: 'Estoque baixo', query: ref('query', 'sample-alert-alert-9')}]);
  const alert = historyRow({...item, query: ref('query', 'sample-alert-alert-9'), source: 'alert', queryName: null});
  assert.deepEqual([alert.source, alert.sourceHref, alert.sourceKind], ['Estoque baixo', '#/alerts?id=alert-9', 'alert']);
  const preview = historyRow({...item, query: ref('query', 'sample-alert-preview-0123'), source: 'alert', queryName: null});
  assert.deepEqual([preview.source, preview.sourceHref], ['Alert preview', null]);
  const gone = historyRow({...item, query: ref('query', 'sample-alert-deleted'), source: 'alert', queryName: null});
  assert.deepEqual([gone.source, gone.sourceHref], ['Alert', null]);
  setAlertNames([]);
});

test('the Query History list: "User: Me", every filter enabled, counter, Reset filters, links and the expanded SQL', () => {
  const sql = Array.from({length: 12}, (_, i) => `line_${i}`).join('\n');
  const rows = [
    {id: 'r1', status: 'Succeeded', name: 'select 1', formatted: sql, startedAt: '11/01/2026, 09:58:25 AM', duration: '1.00 s', durationMs: 1000, source: 'Pedidos', sourceHref: '#/editor?id=q-1', computeName: 'Starter', computeHref: '#/compute?warehouse=p1', user: 'ana'},
    {id: 'r2', status: 'Failed', name: 'select 2', formatted: 'SELECT\n  2', startedAt: '11/01/2026, 09:58:24 AM', duration: '—', source: 'Alert', computeName: 'p9', user: 'ana'},
  ];
  const html = queryHistoryView({ui: {columns: ['name', 'startedAt', 'duration', 'source', 'computeName', 'user', 'insights'], expanded: ['r1', 'r2'], userLabel: 'Me (ana@example.invalid)'}, data: {rows, more: true, status: 'success'}});
  const labels = [...html.matchAll(/data-a="historyFilter" data-value="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(labels, ['user', 'range', 'compute', 'duration', 'status', 'statement', 'source', 'statementId'], 'Datacube filter order');
  assert.equal(/data-a="historyFilter"[^>]*disabled/.test(html), false, 'no filter is disabled');
  assert.ok(html.includes('User: Me (ana@example.invalid)'));
  assert.ok(html.includes('2+ queries'), 'the counter says more are loading as the list scrolls');
  assert.ok(html.includes('data-a="historyReset"'));
  const heads = [...html.matchAll(/role="columnheader"[^>]*>(?:<button[^>]*>)?([A-Za-z ]+)/g)].map(m => m[1]);
  assert.deepEqual(heads, ['Query', 'Started at', 'Duration', 'Source', 'Compute', 'User', 'Insights']);
  assert.ok(html.includes('href="#/editor?id=q-1"') && html.includes('href="#/compute?warehouse=p1"'));
  assert.ok(html.includes('Collapse toggle query text'));
  assert.equal((html.match(/data-a="historyFullText"/g) || []).length, 1, 'only the long statement offers "Expand query text"');
  assert.ok(html.includes('Expand query text') && html.includes('history-query-clamped'));
  assert.ok(!html.includes('historyPage'), 'no pages: the list grows as it scrolls');
  const full = queryHistoryView({ui: {expanded: ['r1'], fullText: ['r1']}, data: {rows: rows.slice(0, 1), status: 'success'}});
  assert.ok(!full.includes('historyFullText') && full.includes('1 query'));
  assert.ok(!full.includes('history-query-clamped'));
});

test('Queries sort by Relevance (default), Name, Modified and Created at, all accepted by the contract', () => {
  assert.deepEqual(querySorts.map(([, label]) => label), ['Relevance', 'Name', 'Modified', 'Created at']);
  const declared = parameters('/v1/queries');
  assert.ok(querySorts.every(([value]) => declared.sort.enum.includes(value)));
});
