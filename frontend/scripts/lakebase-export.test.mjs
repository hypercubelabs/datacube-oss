// Datacube Database (DAT-248, CMP-05): connections graph coming from /metrics/activity and CSV/JSON export generated in the client.
import test from 'node:test';
import assert from 'node:assert/strict';

await import('./loader/register.mjs');
(await import('./loader/dom-stub.mjs')).installDom({hash: '#/lakebase'});
const {examples} = await import('../../contracts/src/lakebase.mjs');
const {lakebaseApi} = await import('../src/services/lakebase.js');
const {pageLakebase, lbState, resultView} = await import('../src/pages/lakebase.js');
const {csvCell, toCsv, toJson, previewSql, exportFileName, exportResult} = await import('../src/services/lakebase-export.js');
const project = structuredClone(examples.LakebaseProject);
const sample = (minute, n) => ({observedAt: `2026-11-02T12:${String(minute).padStart(2, '0')}:00Z`, total: n + 2, active: n, idle: 2, idleInTransaction: 0, unclassified: 0, databaseLimit: 100});

test('Monitoring calls /metrics/activity with the window and draws the series and the limit', async () => {
  const calls = [];
  globalThis.fetch = async path => {
    if (path === '/auth/state') return {ok: true, status: 200, json: async () => ({authenticated: false, setupRequired: false, recoveryRequired: false, csrfToken: 'c'.repeat(40)})};
    calls.push(path);
    return {ok: true, status: 200, json: async () => ({window: 'day', items: [sample(0, 1), sample(5, 3), sample(10, 2)]}), headers: {get: () => null}};
  };
  await (await import('../src/real/auth.js')).initializeAuth();
  const history = await lakebaseApi.activity(project.id, 'day');
  assert.equal(calls.at(-1), `/v1/lakebase/projects/${project.id}/metrics/activity?window=day`);
  await assert.rejects(lakebaseApi.activity(project.id, 'year'));
  const u = lbState();
  Object.assign(u, {status: 'ready', data: structuredClone(examples.LakebaseProjectPage), project, projectStatus: 'ready'});
  u.metrics = {projectId: project.id, status: 'ready', error: null, data: {database: 'd', observedAt: '2026-11-02T12:00:00Z', statsResetAt: null, trackCounts: true, connections: 3,
    databaseSizeBytes: '1', transactionsCommitted: '1', transactionsRolledBack: '0', blocksRead: '0', blocksHit: '0', rowsReturned: '0', rowsFetched: '0', rowsInserted: '0', rowsUpdated: '0', rowsDeleted: '0', tempFiles: '0', tempBytes: '0', deadlocks: '0'}};
  u.activity = {projectId: project.id, window: 'day', status: 'ready', data: history, error: null};
  const sub = 'projects/' + project.id + '/branches/production/monitoring';
  let html = pageLakebase({sub});
  assert.equal((html.match(/<polyline class="lb-ch-line/g) || []).length, 3, 'active, idle e idle in transaction');
  assert.match(html, /class="lb-ch-limit"/);
  assert.match(html, /<option value="day" selected/);
  assert.match(html, /Last 7 days/);
  assert.ok(!/CPU usage|RAM usage/i.test(html.replace(/CPU and RAM per project/, '')), 'without invented CPU/RAM');
  u.activity = {projectId: project.id, window: 'hour', status: 'ready', data: {window: 'hour', items: []}, error: null};
  assert.match(pageLakebase({sub}), /No samples yet/);
  u.project = {...project, compute: {...project.compute, state: 'SUSPENDED'}};
  assert.match(pageLakebase({sub}), /suspended/i);
  u.project = project;
});

test('CSV: injection of neutralised formula, quotation marks, commas and escape breaks', () => {
  for (const bad of ['=1+1', '+SUM(A1)', '-2+3', '@cmd', '\tx', '\rx']) assert.ok(csvCell(bad).replace(/^"/, '').startsWith("'"), bad);
  assert.equal(csvCell('-5'), '-5', 'Simple number stays as it is');
  assert.equal(csvCell(null), '');
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('diz "oi"'), '"diz ""oi"""');
  assert.equal(csvCell('l1\nl2'), '"l1\nl2"');
  const csv = toCsv([{name: 'id'}, {name: '=nome'}], [['1', '=HYPERLINK("x")'], ['2', null]]);
  assert.equal(csv, '﻿id,\'=nome\r\n1,"\'=HYPERLINK(""x"")"\r\n2,\r\n');
  const json = JSON.parse(toJson([{name: 'a'}, {name: 'a'}], [['1', null]]));
  assert.deepEqual(json, [{a: '1', a_2: null}]);
  assert.equal(previewSql('public', 'we"ird', 5000), 'SELECT * FROM "public"."we""ird" LIMIT 1000');
  assert.equal(exportFileName(['pedidos-app', 'public', 'a b/c'], 'csv', new Date('2026-11-07T10:00:00Z')), 'pedidos-app-public-a-b-c-2026-11-07.csv');
  assert.equal(exportResult('csv', {columns: [], rows: []}), null);
});

test('result truncated by server warns partial export; complete does not warn', () => {
  const base = {command: 'SELECT', rowCount: 2, columns: [{name: 'id', type: 'int4'}], rows: [['1'], ['2']]};
  let html = resultView({...base, truncated: true}, 'sql');
  assert.match(html, /Partial export: results were truncated to 2 rows/);
  assert.match(html, /data-a="lbExport"[^>]*data-value="csv"/);
  assert.match(html, /data-value="json"/);
  html = resultView({...base, truncated: false}, 'preview');
  assert.ok(!html.includes('Partial export'));
  assert.match(html, /data-src="preview"/);
  assert.ok(!resultView({command: 'INSERT', rowCount: 1, columns: [], rows: [], truncated: false}, 'sql').includes('lbExport'));
});

test('Tables: Preview loads by selected relation and offers downloads', () => {
  const u = lbState();
  const item = {schema: 'public', name: 'pedidos', kind: 'table', columnCount: 1, columnsTruncated: false, columns: [{name: 'id', dataType: 'integer', position: 1, notNull: true}]};
  Object.assign(u, {status: 'ready', data: structuredClone(examples.LakebaseProjectPage), project, projectStatus: 'ready', tableSelected: 'public/pedidos'});
  u.tables = {projectId: project.id, branch: 'production', status: 'ready', error: null, data: {database: 'd', role: 'r', observedAt: '2026-11-02T12:00:00Z', items: [item], truncated: false}};
  const sub = 'projects/' + project.id + '/branches/production/tables';
  u.preview = null;
  let html = pageLakebase({sub});
  assert.match(html, /data-a="lbPreviewTable" data-value="public\/pedidos"/);
  assert.ok(!html.includes('lbExport'));
  u.preview = {key: `${project.id}/production/public/pedidos`, status: 'ready', error: null, schema: 'public', name: 'pedidos', result: {command: 'SELECT', rowCount: 1, columns: [{name: 'id', type: 'int4'}], rows: [['7']], truncated: false}};
  html = pageLakebase({sub});
  assert.match(html, /data-src="preview"/);
  u.preview = null;
});

test('Tables: Preview line editing with primary key only; writing goes to the line route with Idempotency-Key', async () => {
  const calls = [];
  globalThis.fetch = async (path, init = {}) => {
    if (path === '/auth/state') return {ok: true, status: 200, json: async () => ({authenticated: false, setupRequired: false, recoveryRequired: false, csrfToken: 'c'.repeat(40)})};
    calls.push({path, method: init.method, body: init.body ? JSON.parse(init.body) : null, key: init.headers?.['Idempotency-Key'] ?? null, etag: init.headers?.['If-Match'] ?? null});
    return {ok: true, status: 200, json: async () => ({op: 'update', rowCount: 1}), headers: {get: () => null}};
  };
  await (await import('../src/real/auth.js')).initializeAuth();
  await lakebaseApi.writeRow(project, 'public', 'pedidos "x"', {op: 'update', key: {id: '1'}, values: {nome: null}});
  assert.deepEqual(calls.at(-1).body, {op: 'update', key: {id: '1'}, values: {nome: null}});
  assert.equal(calls.at(-1).path, `/v1/lakebase/projects/${project.id}/tables/public/${encodeURIComponent('pedidos "x"')}/rows`);
  assert.ok(calls.at(-1).key && !calls.at(-1).etag);
  await assert.rejects(lakebaseApi.writeRow(project, 'public', 'pedidos', {op: 'insert', values: {a: 'b'}}), /unexpected format/);

  const u = lbState();
  const item = {schema: 'public', name: 'pedidos', kind: 'table', columnCount: 2, columnsTruncated: false, primaryKey: ['id'], columns: [{name: 'id', dataType: 'integer', position: 1, notNull: true}, {name: 'nome', dataType: 'text', position: 2, notNull: false}]};
  Object.assign(u, {status: 'ready', data: structuredClone(examples.LakebaseProjectPage), project, projectStatus: 'ready', tableSelected: 'public/pedidos'});
  u.tables = {projectId: project.id, branch: 'production', status: 'ready', error: null, data: {database: 'd', role: 'r', observedAt: '2026-11-02T12:00:00Z', items: [item], truncated: false}};
  const sub = 'projects/' + project.id + '/branches/production/tables';
  const result = {command: 'SELECT', rowCount: 1, columns: [{name: 'id', type: 'int4'}, {name: 'nome', type: 'text'}], rows: [['7', null]], truncated: false};
  u.preview = {key: `${project.id}/production/public/pedidos`, status: 'ready', error: null, schema: 'public', name: 'pedidos', result};
  let html = pageLakebase({sub});
  assert.match(html, /data-dbl="lbCellEdit" data-r="0" data-c="1"/);
  assert.match(html, /data-a="lbRowDelete" data-r="0"/);
  assert.match(html, /data-a="lbAddRow"(?![^>]*disabled)/);
  u.preview.edit = {r: 0, c: 1, value: '', isNull: true};
  html = pageLakebase({sub});
  assert.match(html, /data-a="lbCellSave"/); assert.match(html, /data-a="lbCellCancel"/);
  u.preview.edit = null;
  u.tables.data.items[0] = {...item, primaryKey: []};
  html = pageLakebase({sub});
  assert.ok(!html.includes('lbCellEdit') && !html.includes('lbRowDelete'));
  assert.match(html, /no primary key/);
  assert.match(html, /data-a="lbAddRow"[^>]*disabled/);
  u.preview = null;
});

test('API date: serialized path and filters, example without real token and ligada/desligada screen (DAT-248)', async () => {
  const {dataApiPath, dataApiExample, filterValue, parseTableRef, rowsToResult} = await import('../src/services/lakebase-data-api.js');
  assert.equal(dataApiPath('p1', 'public', 'pedidos', {select: ['id', 'nome'], order: [{column: 'id', direction: 'desc'}], limit: 10, filters: [{column: 'id', op: 'in', value: ['1', 'a,b']}, {column: 'ativo', op: 'is', value: true}, {column: 'nome', op: 'like', value: 'A*'}]}),
    '/v1/lakebase/projects/p1/data-api/public/pedidos?select=id%2Cnome&order=id.desc&limit=10&id=in.(1%2C%22a%2Cb%22)&ativo=is.true&nome=like.A*');
  assert.equal(dataApiPath('p1', 'my schema', 't/1'), '/v1/lakebase/projects/p1/data-api/my%20schema/t%2F1');
  assert.equal(dataApiPath('p1', 'public', 't', {limit: 5000}).endsWith('?limit=1000'), true, 'maximum limit');
  assert.equal(filterValue('in', ['x"y']), 'in.("x\\"y")');
  assert.throws(() => filterValue('drop', '1'));
  assert.throws(() => filterValue('is', 'maybe'));
  assert.deepEqual(parseTableRef('sales.orders'), {schema: 'sales', table: 'orders'});
  assert.deepEqual(parseTableRef('orders'), {schema: 'public', table: 'orders'});
  assert.equal(parseTableRef('  '), null);
  assert.deepEqual(rowsToResult([{a: '1', b: null}, {a: '2', c: 'x'}]).rows, [['1', null, null], ['2', null, 'x']]);
  assert.match(dataApiExample('https://dc.example.invalid', 'p1'), /Bearer <YOUR_API_TOKEN>/);

  const u = lbState();
  const off = structuredClone(project);
  Object.assign(u, {status: 'ready', data: structuredClone(examples.LakebaseProjectPage), project: off, projectStatus: 'ready', dataApi: null, tables: null});
  const sub = 'projects/' + project.id + '/branches/production/data-api';
  let html = pageLakebase({sub});
  assert.match(html, /Disabled/); assert.match(html, /data-a="lbDataApiAsk"/); assert.ok(!html.includes('lb-dataapi-try'), 'without Try it while off');
  assert.match(html, /<a class="lb-nav-item sitem active" href="[^"]*data-api"/, 'menu item enabled');
  u.project = {...off, dataApiEnabled: true};
  u.dataApi = {table: 'public.pedidos', status: 'ready', ref: {schema: 'public', table: 'pedidos'}, result: rowsToResult([{id: '1', nome: null}])};
  html = pageLakebase({sub});
  assert.match(html, /Enabled/); assert.match(html, /\/data-api<\/code>/); assert.match(html, /Bearer &lt;YOUR_API_TOKEN&gt;/);
  assert.match(html, /<th>id /); assert.match(html, /lb-null/); assert.match(html, /data-src="dataapi"/);
  u.project = {...off, dataApiEnabled: true, access: {canUse: true, canManage: false}};
  html = pageLakebase({sub});
  assert.ok(!html.includes('lbDataApiAsk'), 'Can use does not turn on or off'); assert.match(html, /Only users with Can manage/);
  assert.ok(html.includes('lb-dataapi-try') && html.includes('Bearer'), 'Can use reads by Data API, with the role of the person himself');
  assert.match(html, /your own role/);
  u.project = project; u.dataApi = null;
});
