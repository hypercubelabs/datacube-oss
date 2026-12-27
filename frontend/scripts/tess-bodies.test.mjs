// Focal check: the requests Tess receives match the v1 schemas (TessSql*Request, TessCatalog*Request, TessDashboardWidgetRequest),
// the answers the screens read match TessAssistantResponse, and an installation without a model is shown as unavailable.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {bodies, tessError, UNAVAILABLE} from '../src/services/tess-api.js';
import {tableNamesIn} from '../src/services/tess-context.js';
import {widgetBody} from '../src/services/dashboard-bodies.js';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict:false, allErrors:true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const check = name => ajv.getSchema('datacube#/$defs/' + name);
const ok = (name, body) => assert.ok(check(name)(body), JSON.stringify(check(name).errors));
const ref = (kind, id, version = 'v2') => ({tenantId:'installation', workspaceId:'default', kind, id, version});
const dataset = ref('dataset', '6e9d6391-6912-4a35-86c8-f08f04598af5');

test('every request carries the model policy and the token limit and matches its schema', () => {
  for (const language of ['python','sql']) {
    const body = bodies.notebook({prompt:'Conte os pedidos',language,cellSource:'',neighbors:[{language:'sql',source:'select 1'}],datasets:[dataset]});
    ok('TessNotebookGenerateRequest', body); assert.equal(body.prompt,'Conte os pedidos'); assert.equal(body.language,language);
  }
  ok('TessSqlGenerateRequest', bodies.generate({prompt:'pedidos acima de 100', datasets:[dataset]}));
  ok('TessSqlExplainRequest', bodies.explain({sql:'SELECT * FROM pedidos', datasets:[dataset]}));
  ok('TessSqlFixRequest', bodies.fix({sql:'SELECT x FROM pedidos', error:'Binder Error: x', datasets:[dataset]}));
  ok('TessCatalogDescribeRequest', bodies.describe({dataset}));
  ok('TessCatalogDescribeRequest', bodies.describe({dataset, columns:['valor', 'valor', 'cliente']}));
  ok('TessCatalogAskRequest', bodies.ask({dataset, resultId:'fbe8166d-c7ac-4a93-808b-c6a0ca048773', prompt:'qual o total?'}));
  const widget = {id:'w1', title:'Total', kind:'counter', query:ref('query', 'q1', '3'), mapping:{value:'total'}};
  ok('TessDashboardWidgetRequest', bodies.widget({prompt:'um contador', datasets:[dataset]}));
  ok('TessDashboardWidgetRequest', bodies.widget({prompt:'troque por barras', datasets:[], currentWidget:widgetBody(widget)}));
  assert.equal(bodies.generate({prompt:'x', datasets:[]}).modelPolicy, 'default');
  assert.ok(bodies.generate({prompt:'x', datasets:[]}).maxOutputTokens >= 64);
});
test('bad input is refused before the call', () => {
  assert.throws(() => bodies.generate({prompt:'   ', datasets:[]}));
  assert.throws(() => bodies.generate({prompt:'x'.repeat(16001), datasets:[]}));
  assert.throws(() => bodies.fix({sql:'select 1', error:'', datasets:[]}));
  assert.throws(() => bodies.describe({dataset:null}));
  assert.throws(() => bodies.ask({dataset, resultId:'', prompt:'x'}));
  assert.equal(bodies.generate({prompt:'x', datasets:Array.from({length:30}, () => dataset)}).datasets.length, 16);
  assert.equal(bodies.generate({prompt:'x', datasets:[ref('query', 'q1')]}).datasets.length, 0);
});
test('the answers the screens read match TessAssistantResponse', () => {
  const base = {ref:ref('assistant_response', 'r1', '1'), answer:'ok', sources:[], modelInvocation:ref('model_invocation', 'm1', '1'), usage:{inputTokens:10, outputTokens:5, costUsd:null, costKind:'not_measured'}};
  ok('TessAssistantResponse', {...base, operation:'sql.generate', payload:{sql:'SELECT 1'}});
  ok('TessAssistantResponse', {...base, operation:'sql.fix', payload:{sql:'SELECT 1'}});
  ok('TessAssistantResponse', {...base, operation:'sql.explain', payload:{explanation:'x'}});
  ok('TessAssistantResponse', {...base, operation:'catalog.describe', payload:{description:'d', columns:[{name:'valor', description:'v'}]}});
  ok('TessAssistantResponse', {...base, operation:'catalog.ask', payload:{explanation:'x'}});
  ok('TessAssistantResponse', {...base, operation:'dashboard.widget', payload:{widget:{id:'w', title:'t', kind:'text', markdown:'oi'}}});
});
test('no model configured shows as an unavailable assistant, never as an answer', () => {
  for (const status of [404, 503]) assert.equal(tessError({status}).message, UNAVAILABLE);
  assert.equal(tessError({status:422, code:'capability_unsupported', details:[{field:'routing', reason:'x'}]}).unavailable, true);
  const format = tessError({status:422, code:'capability_unsupported'}); assert.equal(format.unavailable, false); assert.match(format.message, /format/);
  assert.equal(tessError({status:403}).unavailable, false);
  assert.match(tessError({status:400, code:'invalid_schema', details:[{field:'model.output', reason:'invalid'}]}).message, /format it couldn't read/);
  assert.match(tessError({status:400, code:'invalid_schema', details:[{field:'body', reason:'invalid'}]}).message, /Shorten/);
  assert.match(tessError({status:429}).message, /limit/);
});
test('each failure has its own friendly kind: provider, limit, permission, key, off', () => {
  const kind = (status, ...fields) => tessError({status, details: fields.map(field => ({field, reason: 'x'}))}).kind;
  assert.equal(kind(429), 'limit');
  assert.equal(kind(403), 'denied');
  assert.equal(kind(403, 'routing'), 'unavailable');
  assert.equal(kind(503, 'routing'), 'provider');
  assert.equal(kind(503, 'credential'), 'config');
  assert.equal(kind(503, 'endpoint'), 'config');
  assert.equal(kind(503), 'unavailable');
  assert.equal(kind(502), 'provider');
  assert.equal(kind(500), 'provider');
  assert.equal(tessError({status: 503, details: [{field: 'routing', reason: 'conflict'}]}).unavailable, false);
  assert.match(tessError({status: 502}).message, /did not answer/);
});
test('tables named in the SQL are the datasets sent', () => {
  assert.deepEqual(tableNamesIn('SELECT * FROM workspace.default.Pedidos p JOIN "pedidos_quarentena" q ON 1=1'), ['pedidos', 'pedidos_quarentena']);
  assert.deepEqual(tableNamesIn('select 1'), []);
});
