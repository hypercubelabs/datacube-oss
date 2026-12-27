// Focal check: the bodies the dashboards screen sends match the v1 schemas (widget run, widget read, draft).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {widgetRunBody, widgetReadBody, draftBody} from '../src/services/dashboard-bodies.js';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict: false, allErrors: true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const check = name => ajv.getSchema('datacube#/$defs/' + name);
const valid = (name, body) => assert.ok(check(name)(body), name + ': ' + JSON.stringify(check(name).errors));
const queryRef = {tenantId: 't', workspaceId: 'w', kind: 'query', id: 'pedidos-dashboard-20261023', version: '1'};

test('widget run body is a complete AppWidgetRunRequest for draft, published and a numbered version', () => {
  for (const mode of ['draft', 'published', 'v3']) valid('AppWidgetRunRequest', widgetRunBody(mode));
  assert.equal(check('AppWidgetRunRequest')({...widgetRunBody('draft'), version: 'latest'}), false, 'unknown versions are refused');
  const {inputs, ...without} = widgetRunBody('draft');
  assert.ok(check('AppWidgetRunRequest')(without), 'inputs is optional since c547772');
});
test('widget read body is a complete AppWidgetReadRequest', () => {
  valid('AppWidgetReadRequest', widgetReadBody('draft', 'run-1'));
  valid('AppWidgetReadRequest', widgetReadBody('published', 'run-1', {cursor: 'abc', limit: 50}));
  assert.equal(check('AppWidgetReadRequest')({version: 'draft', limit: 100}), false, 'cursor and resultId are required (may be null)');
});
test('draft body keeps only the fields of DashboardDraftRequest', () => {
  const doc = {title: 'Pedidos', extra: 1, pages: [{id: 'page-1', title: 'Page 1', ui: true, widgets: [
    {id: 'widget-1', title: 'Tabela', kind: 'table', query: queryRef, mapping: {columns: ['pedido_id', 'valor']}, local: 1},
    {id: 'widget-2', title: 'Total', kind: 'counter', query: queryRef, mapping: {value: 'valor'}},
    {id: 'widget-3', title: 'Barras', kind: 'bar', query: queryRef, mapping: {x: 'cliente', y: ['valor']}},
  ]}]};
  valid('DashboardDraftRequest', draftBody(doc));
  assert.equal(check('DashboardDraftRequest')(doc), false, 'extra fields are refused, so the body must be projected');
});
test('draft body carries text widgets (no query, no mapping) and optional layouts', () => {
  const doc = {title: 'Pedidos', pages: [{id: 'page-1', title: 'Page 1', widgets: [
    {id: 'text-1', title: 'Text', kind: 'text', markdown: '## Resumo', query: null, mapping: null, layout: {x: 0, y: 0, w: 6, h: 2}},
    {id: 'widget-2', title: 'Total', kind: 'counter', query: queryRef, mapping: {value: 'valor'}, layout: {x: 6, y: 0, w: 3, h: 3}},
  ]}]};
  const body = draftBody(doc);
  valid('DashboardDraftRequest', body);
  assert.deepEqual(Object.keys(body.pages[0].widgets[0]).sort(), ['id', 'kind', 'layout', 'markdown', 'title']);
  assert.equal(check('DashboardDraftRequest')({...body, pages: [{...body.pages[0], widgets: [{...body.pages[0].widgets[0], markdown: 'x'.repeat(20001)}]}]}), false, 'markdown is limited to 20000');
  valid('DashboardDraftRequest', {...body, parentId: 'home-1'});
});
test('the empty inputs of a widget run cannot be forwarded as they are to a query run', () => {
  // AppWidgetRunRequest requires `inputs` (empty is valid), but QueryRequest refuses an empty list; it must be omitted there.
  const budget = widgetRunBody('draft').budget;
  assert.equal(check('QueryRequest')({query: queryRef, parameters: {}, inputs: [], budget}), false);
  valid('QueryRequest', {query: queryRef, parameters: {}, budget});
});
// Global filters and schedule (DAT-55): filters in the draft, filterValues in the widget run, schedule request and answer.
import {scheduleRequest} from '../src/services/dashboard-bodies.js';
import {toTyped, fromTyped, FILTER_TYPES} from '../src/services/typed-values.js';
import {scheduleRow} from '../src/services/dashboards-api.js';
test('typed values of every filter type are valid TypedValues and read back to text', () => {
  const samples = {string: 'norte', integer: '10', decimal: '12.50', double: '1.5e3', boolean: 'true', date: '2026-10-23', timestamp: '2026-10-23 09:30'};
  for (const type of FILTER_TYPES) { const typed = toTyped(type, samples[type]); valid('TypedValue', typed); assert.equal(typed.type, type); }
  assert.equal(fromTyped(toTyped('timestamp', '2026-10-23 09:30')), '2026-10-23 09:30');
  assert.equal(fromTyped(toTyped('boolean', 'false')), 'false');
  for (const [type, text] of [['integer', '1.5'], ['decimal', 'abc'], ['date', '2026-02-30'], ['timestamp', '2026-10-23'], ['boolean', 'sim']]) assert.throws(() => toTyped(type, text), type);
});
test('draft body carries filters (up to 20, typed default) and the widget run carries filterValues', () => {
  const doc = {title: 'Pedidos', pages: [{id: 'page-1', title: 'Page 1', widgets: [{id: 'w1', title: 'T', kind: 'table', query: queryRef, mapping: {columns: ['a']}}]}], filters: [{column: 'minimo', type: 'decimal', default: toTyped('decimal', '10')}, {column: 'regiao', type: 'string', default: toTyped('string', 'norte')}]};
  const body = draftBody(doc); valid('DashboardDraftRequest', body); assert.equal(body.filters.length, 2);
  valid('DashboardDraftRequest', draftBody({...doc, filters: undefined}));
  assert.equal(check('DashboardDraftRequest')({...body, filters: Array.from({length: 21}, (_, i) => ({column: 'c' + i, type: 'string', default: toTyped('string', 'x')}))}), false);
  const run = widgetRunBody('draft', {minimo: toTyped('decimal', '20')}); valid('AppWidgetRunRequest', run); assert.equal(run.filterValues.minimo.value, '20');
  assert.equal('filterValues' in widgetRunBody('draft'), false);
});
test('schedule request, commands and answer match the contract', () => {
  valid('DashboardScheduleRequest', scheduleRequest({scheduleType: 'Simple', interval: '1', unit: 'days'}));
  assert.deepEqual(scheduleRequest({scheduleType: 'Advanced', cron: '0 6 * * 1-5'}), {cron: '0 6 * * 1-5', timezone: 'UTC'});
  assert.throws(() => scheduleRequest({scheduleType: 'Advanced', cron: 'x'}));
  valid('DashboardScheduleCommand', {});
  const answer = {dashboard: queryRef, cron: '0 0 */1 * *', timezone: 'UTC', state: 'paused', publishedVersion: 'v2', revision: 3, nextRunAt: '2026-10-24T00:00:00Z', createdAt: '2026-10-23T10:00:00Z'};
  valid('DashboardSchedule', {...answer, dashboard: {...queryRef, kind: 'dashboard'}});
  const row = scheduleRow(answer, '"3"'); assert.equal(row.state, 'paused'); assert.equal(row.etag, '"3"'); assert.equal(scheduleRow(answer).etag, '"3"');
});

test('cross-filter is methadata persisted only in supported source types',()=>{
 const widget={id:'w',title:'W',kind:'table',query:queryRef,mapping:{columns:['region']},crossFilter:{column:'region',filter:'selected_region',privateRows:['never']}};
 const body=draftBody({title:'D',pages:[{id:'p',title:'P',widgets:[widget]}],filters:[{column:'selected_region',type:'string',default:{type:'string',value:''}}]});valid('DashboardDraftRequest',body);assert.deepEqual(body.pages[0].widgets[0].crossFilter,{column:'region',filter:'selected_region'});
 assert.equal(check('DashboardWidget')({...body.pages[0].widgets[0],kind:'line',mapping:{x:'region',y:['amount']}}),false);
});

test('new types persist typed mapping and refuse bins/series undue',()=>{
 for(const [kind,mapping]of [['area',{x:'region',y:['amount']}],['pie',{x:'region',y:['amount']}],['scatter',{x:'id',y:['amount']}],['histogram',{value:'amount',bins:10}]]){const body=draftBody({title:'D',pages:[{id:'p',title:'P',widgets:[{id:'w',title:'W',kind,query:queryRef,mapping}]}]});valid('DashboardDraftRequest',body);assert.deepEqual(body.pages[0].widgets[0].mapping,mapping);}
 const widget={id:'w',title:'W',kind:'histogram',query:queryRef,mapping:{value:'amount',bins:0}};assert.equal(check('DashboardWidget')(widget),false);assert.equal(check('DashboardWidget')({...widget,kind:'pie',mapping:{x:'region',y:['amount','other']}}),false);
});

// DAT-276 (front DSH): New bodies (datasets, spindle and subscribers), Export/Import file, list filters and screen proof.
import {spawnSync} from 'node:child_process';
import {exportDashboard, parseDashboardFile} from '../src/services/dashboard-files.js';
import {listFilters, visibleDashboards, emptyFilters, dashboardSamples, sampleDraft, tagDomain} from '../src/services/dashboard-list.js';
import {filterParams} from '../src/services/list-meta.js';
test('DSH: Datesets tab Date, spindle and subscribers of the schedule follow the contract', () => {
  const doc = {title: 'D', pages: [{id: 'p', title: 'P', widgets: [{id: 'w', title: 'W', kind: 'table', query: queryRef, mapping: {columns: ['a']}}]}], datasets: [{...queryRef, id: 'q2', version: 3, extra: true}]};
  const body = draftBody(doc); valid('DashboardDraftRequest', body);
  assert.deepEqual(body.datasets, [{tenantId: 't', workspaceId: 'w', kind: 'query', id: 'q2', version: '3'}]);
  assert.equal('datasets' in draftBody({...doc, datasets: []}), false);
  assert.equal(check('DashboardDraftRequest')({...body, datasets: [{...queryRef, version: 'current'}]}), false, 'dataset has fixed version');
  // R3B (DSH-18): subscribers are persons and notification destinations, without repetition and up to 100.
  const zone = scheduleRequest({scheduleType: 'Simple', interval: '1', unit: 'days', timezone: 'America/Sao_Paulo', subscribers: [{kind: 'destination', id: 'dest-1'}, {kind: 'destination', id: 'dest-1'}, {kind: 'user', id: 'ana'}, {kind: 'user', id: 'dest-1'}]});
  valid('DashboardScheduleRequest', zone); assert.deepEqual(zone, {cron: '0 0 * * *', timezone: 'America/Sao_Paulo', subscribers: [{kind: 'destination', id: 'dest-1'}, {kind: 'user', id: 'ana'}, {kind: 'user', id: 'dest-1'}]});
  assert.deepEqual(scheduleRequest({scheduleType: 'Advanced', cron: '0 6 * * 1-5', timezone: 'UTC', subscribers: []}), {cron: '0 6 * * 1-5', timezone: 'UTC'});
  assert.throws(() => scheduleRequest({scheduleType: 'Advanced', cron: '0 6 * * *', subscribers: Array.from({length: 101}, (_, i) => ({kind: 'user', id: 'p' + i}))}), /100 subscribers/);
  assert.equal(check('DashboardScheduleRequest')({cron: '0 6 * * *', timezone: 'UTC', subscribers: ['dest-1']}), false, 'assinante tem tipo');
  valid('DashboardSchedule', {dashboard: {...queryRef, kind: 'app'}, cron: '0 6 * * *', timezone: 'Europe/Lisbon', state: 'active', publishedVersion: 'v1', revision: 1, nextRunAt: '2026-11-03T06:00:00Z', createdAt: '2026-11-02T10:00:00Z'});
  valid('DashboardSchedule', {dashboard: {...queryRef, kind: 'app'}, cron: '0 6 * * *', timezone: 'UTC', state: 'active', publishedVersion: 'v1', revision: 1, nextRunAt: '2026-11-03T06:00:00Z', createdAt: '2026-11-02T10:00:00Z', subscribers: [{kind: 'user', id: 'ana'}]});
});
// R4A (DSH-18): Custom email subject, Edit (form from saved calendar) and page with canManage.
import {scheduleDraft} from '../src/services/dashboard-bodies.js';
test('R4A: subject of e-mail, Edit form and canManage follow the contract', () => {
  const body = scheduleRequest({scheduleType: 'Simple', interval: '1', unit: 'days', subject: '  Resumo de vendas  '});
  valid('DashboardScheduleRequest', body); assert.equal(body.subject, 'Resumo de vendas');
  assert.equal('subject' in scheduleRequest({scheduleType: 'Simple', interval: '1', unit: 'days', subject: '   '}), false, 'Empty subject stays out');
  assert.throws(() => scheduleRequest({scheduleType: 'Simple', interval: '1', unit: 'days', subject: 'a\nb'}), /one line/);
  assert.throws(() => scheduleRequest({scheduleType: 'Simple', interval: '1', unit: 'days', subject: 'x'.repeat(201)}), /200 characters/);
  assert.equal(check('DashboardScheduleRequest')({cron: '0 6 * * *', timezone: 'UTC', subject: 'a\tb'}), false, 'the contract refuses control character');
  assert.equal(check('DashboardScheduleRequest')({cron: '0 6 * * *', timezone: 'UTC', subject: 'x'.repeat(201)}), false);
  const schedule = {dashboard: {...queryRef, kind: 'app'}, cron: '0 */2 * * *', timezone: 'America/Sao_Paulo', state: 'active', publishedVersion: 'v1', revision: 2, nextRunAt: '2026-11-03T06:00:00Z', createdAt: '2026-11-02T10:00:00Z', subscribers: [{kind: 'user', id: 'ana'}], subject: 'Resumo'};
  valid('DashboardSchedule', schedule); valid('DashboardSchedulePage', {items: [schedule], canManage: false});
  valid('DashboardSchedulePage', {items: []}); assert.equal(check('DashboardSchedulePage')({items: [], canManage: 'yes'}), false, 'canManage is boolean');
  assert.equal(scheduleRow(schedule).subject, 'Resumo'); assert.equal(scheduleRow({...schedule, subject: undefined}).subject, '');
  const form = scheduleDraft(scheduleRow(schedule, '"2"'));
  assert.deepEqual(form, {timezone: 'America/Sao_Paulo', subscribers: [{kind: 'user', id: 'ana'}], subject: 'Resumo', scheduleType: 'Simple', unit: 'hours', interval: '2', cron: ''});
  assert.deepEqual(scheduleRequest(form), {cron: '0 */2 * * *', timezone: 'America/Sao_Paulo', subscribers: [{kind: 'user', id: 'ana'}], subject: 'Resumo'});
  for (const cron of ['*/15 * * * *', '0 0 */3 * *', '0 0 * * *']) assert.equal(scheduleRequest(scheduleDraft({cron})).cron, cron, cron);
  for (const cron of ['30 6 * * 1-5', '*/75 * * * *', '0 */30 * * *']) { const f = scheduleDraft({cron}); assert.equal(f.scheduleType, 'Advanced', cron); assert.equal(scheduleRequest(f).cron, cron); }
  valid('DashboardScheduleCommand', {});
});
test('DSH: Export generates the Datacube file and Import reads it back in the session workspace', () => {
  const doc = {title: 'Vendas / 2026', pages: [{id: 'p', title: 'P', widgets: [{id: 'w', title: 'W', kind: 'counter', query: queryRef, mapping: {value: 'n'}}, {id: 'n', title: 'Nota', kind: 'text', markdown: 'x'}]}], filters: [], datasets: [queryRef]};
  const file = exportDashboard(doc);
  assert.equal(file.filename, 'Vendas _ 2026.dashboard.json');
  const parsed = parseDashboardFile(file.text, {tenantId: 't2', workspaceId: 'w2'});
  assert.equal(parsed.title, 'Vendas / 2026'); assert.equal(parsed.pages[0].widgets[0].query.workspaceId, 'w2'); assert.equal(parsed.datasets[0].tenantId, 't2');
  valid('DashboardDraftRequest', draftBody(parsed));
  assert.throws(() => parseDashboardFile('{', {tenantId: 't', workspaceId: 'w'}), /valid dashboard JSON/);
  assert.throws(() => parseDashboardFile(JSON.stringify({format: 'lvdash'}), {tenantId: 't', workspaceId: 'w'}), /Datacube/);
});
test('DSH: list filters (route and screen) and gallery examples', () => {
  const now = Date.parse('2026-11-02T12:00:00Z');
  assert.deepEqual(listFilters({filters: {...emptyFilters(), status: ['popular'], location: 'pasta', days: 30}, week: true, mine: true, sort: 'name'}, now), {owner: 'me', tag: undefined, modifiedSince: '2026-10-26T12:00:00Z', sort: 'name', popular: true, parentId: 'pasta'});
  assert.equal(filterParams({popular: true, parentId: 'pasta'}), '&popular=true&parentId=pasta');
  const items = [{id: 'a', name: 'A', favorite: true, certification: 'certified', ownerId: 'u1', tags: ['domain:Finance', 'x']}, {id: 'b', name: 'B', favorite: false, certification: 'deprecated', ownerId: 'u2', tags: []}];
  const shown = filters => visibleDashboards({items, filters: {...emptyFilters(), ...filters}, sharedIds: new Set(['b'])}).map(i => i.id);
  assert.deepEqual(shown({status: ['favorite']}), ['a']); assert.deepEqual(shown({status: ['certified', 'deprecated']}), ['a', 'b']);
  assert.deepEqual(shown({status: ['shared']}), ['b']); assert.deepEqual(shown({owner: 'u2'}), ['b']);
  assert.deepEqual(shown({tags: ['x']}), ['a']); assert.deepEqual(shown({domains: ['finance']}), ['a']);
  assert.equal(tagDomain('domain=Ops'), 'Ops'); assert.equal(tagDomain('ops'), null);
  for (const sample of dashboardSamples) {
    const refs = Object.fromEntries(sample.queries.map((q, n) => [q.key, {...queryRef, id: q.key.replace(/_/g, '-'), version: String(n + 1)}]));
    valid('DashboardDraftRequest', draftBody(sampleDraft(sample, refs)));
  }
});
test('DSH: the dashboard screen links favorite, preview, filters, menus, gallery and editor to the server', () => {
  const run = spawnSync(process.execPath, ['--import', new URL('./loader/register.mjs', import.meta.url).href, new URL('./dashboards-probe.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')], {encoding: 'utf8', timeout: 60000});
  assert.equal(run.status, 0, run.stdout + run.stderr);
});
