// Focal check: the bodies of the notebook screens match the v1 schemas (NotebookCreateRequest, NotebookSaveRequest,
// NotebookExecuteRequest, NotebookAdvanceRequest) and the documents, executions and outputs of the server are read as the screens expect.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {cellsBody, createBody, saveBody, executeBody, rowFrom, resultFrom, tableNames, qualified, signatureOf, resourceId, serverId} from '../src/services/notebooks-bodies.js';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict:false, allErrors:true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const ok = (name, body) => { const check = ajv.getSchema('datacube#/$defs/' + name); assert.ok(check(body), JSON.stringify(check.errors)); };
const cells = [{id:'c1', language:'Markdown', content:'# Title'}, {id:'c2', language:'Python', content:"print('oi')"}, {id:'c3', language:'SQL', content:'SELECT * FROM pedidos'}];
function saveProbe(mode){const run=spawnSync(process.execPath,['--experimental-vm-modules',fileURLToPath(new URL('./notebooks-save-probe.mjs',import.meta.url)),mode],{encoding:'utf8',timeout:10000});assert.equal(run.status,0,run.stdout+run.stderr);return JSON.parse(run.stdout.trim().split('\n').at(-1));}

test('notebook: save uses open revision and does not confirm edition that arrived after upload',()=>{
 const result=saveProbe('snapshot');ok('NotebookSaveRequest',result.sent.body);
 assert.equal(result.sent.path,'/v1/notebooks/n1');assert.equal(result.sent.etag,'"2"');assert.equal(result.reads,0,'does not search new revision to replace CAS');
 assert.equal(result.sent.body.cells[0].source,'print(42)');assert.equal(result.meta.savedSignature,signatureOf([{id:'c1',language:'Python',content:'print(42)'}]));assert.equal(result.dirty,true,'print(99) continua pendente');assert.equal(result.updates,1);
});
test('notebook: review conflict preserves draft and does not change saved receipt',()=>{
 const result=saveProbe('conflict');assert.equal(result.status,409);assert.equal(result.updates,0);assert.equal(result.meta.etag,'"2"');assert.equal(result.meta.version,'v1');assert.equal(result.dirty,true);
});
test('notebook: exit route saves on server; pagehide preserves pending draft without false saved',()=>{
 const probe=mode=>{const run=spawnSync(process.execPath,['--import',new URL('./loader/register.mjs',import.meta.url).href,fileURLToPath(new URL('./notebooks-flush-probe.mjs',import.meta.url)),mode],{encoding:'utf8',timeout:15000});assert.equal(run.status,0,run.stdout+run.stderr);return JSON.parse(run.stdout.trim().split('\n').at(-1));};
 const route=probe('route');ok('NotebookSaveRequest',route.sent.body);assert.equal(route.sent.etag,'"2"');assert.equal(route.sent.body.cells[0].source,'print(42)');assert.equal(route.duringDirty,true);assert.equal(route.afterDirty,false);assert.equal(route.stored,'print(42)');assert.equal(route.draft,null);
 const closing=probe('pagehide');assert.equal(closing.sent,null);assert.equal(closing.duringDirty,true);assert.equal(closing.afterDirty,true);assert.equal(closing.draft.content,'print(42)');assert.equal(closing.stored,'print(1)');
});

test('creating and saving send bodies that match the contract', () => {
  const body = cellsBody(cells);
  assert.deepEqual(body[0], {id:'c1', kind:'markdown', source:'# Title'});
  assert.deepEqual(body[1], {id:'c2', kind:'code', language:'python', source:"print('oi')"});
  ok('NotebookCreateRequest', createBody({name:' Minha análise ', parentId:'ws-abc', language:'python', cells:body}));
  ok('NotebookSaveRequest', saveBody({cells:body}));
  assert.throws(() => createBody({name:'  ', parentId:'x', cells:[]}));
  assert.throws(() => cellsBody([{id:'a', language:'Scala', content:'x'}]));
  assert.throws(() => cellsBody(Array.from({length:101}, (_, i) => ({id:'c' + i, language:'Python', content:''}))));
});
test('cell ids that the contract refuses or repeats are replaced', () => {
  const body = cellsBody([{id:'bad id!', language:'Python', content:''}, {id:'same', language:'Python', content:''}, {id:'same', language:'Python', content:''}]);
  ok('NotebookSaveRequest', saveBody({cells:body}));
  assert.equal(new Set(body.map(c => c.id)).size, 3);
});
test('execution bodies match NotebookExecuteRequest and the advance body is empty', () => {
  ok('NotebookExecuteRequest', executeBody({version:'v2', cellIds:['c2']}));
  ok('NotebookExecuteRequest', executeBody({version:'v2', cellIds:['c3'], datasets:[{tenantId:'t', workspaceId:'w', kind:'dataset', id:'d1', version:'1'}]}));
  assert.deepEqual(executeBody({version:'v1', cellIds:[], datasets:[]}), {version:'v1'});
  ok('NotebookAdvanceRequest', {});
});
test('a notebook document becomes the working copy and keeps its server revision', () => {
  const ref = {tenantId:'t', workspaceId:'w', kind:'notebook', id:'n1', version:'v1'};
  const doc = {ref, asset:{ref:{...ref, version:'r2'}, parent:{...ref, kind:'folder', id:'f1'}, kind:'notebook', name:'teste-nb', ownerSubjectId:'s', classification:'internal', revision:2}, version:{ref:{...ref, kind:'version'}, state:'published', branch:'main', parent:null, digest:'sha256:' + 'a'.repeat(64), publishedAt:'2026-10-24T00:00:00.000Z'}, language:'python', cells:[{id:'c1', kind:'markdown', source:'# a'}, {id:'c2', kind:'code', language:'sql', source:'SELECT 1'}], revision:2, executionMode:'stateless'};
  ok('NotebookDocument', doc);
  const row = rowFrom(doc, '"2"');
  assert.equal(row.id, resourceId('n1'));
  assert.equal(serverId(row.id), 'n1');
  assert.equal(row.language, 'Markdown');
  assert.equal(row.cells[0].language, 'SQL');
  assert.equal(row.remote.savedSignature, signatureOf([{id:'c1', language:'Markdown', content:'# a'}, {id:'c2', language:'SQL', content:'SELECT 1'}]));
});
test('outputs are shown as text, table or error and say when they were cut', () => {
  const run = {tenantId:'t', workspaceId:'w', kind:'run', id:'r1', version:'1'};
  const text = {cellId:'c2', run, attemptId:'a1', kind:'text', text:'oi\n', truncated:false};
  const table = {cellId:'c3', run, attemptId:'a1', kind:'table', columns:['a', 'b'], rows:[[1, 'x'], [2, null]], truncated:true};
  const error = {cellId:'c4', run, attemptId:'a1', kind:'error', text:'NameError: x', truncated:false};
  ok('NotebookOutputPage', {items:[text, table, error], nextCursor:null});
  assert.deepEqual(resultFrom([text]), {kind:'text', text:'oi\n'});
  const shown = resultFrom([table]);
  assert.deepEqual(shown.rows, [{a:1, b:'x'}, {a:2, b:null}]);
  assert.equal(shown.note, 'Output truncated');
  assert.deepEqual(resultFrom([error]), {kind:'error', message:'NameError: x'});
});
// DAT-248 (E6-19, SET-07): Plotly picture of Python cell. Passes the contract, becomes a dewable place on the exit and follows the Plotly key.
import {spawnSync} from 'node:child_process';
import {plotArguments} from '../src/services/plotly-renderer.js';
test('Plotly figures from a Python cell are drawn, with the toolbar that Settings › Plotly chooses', () => {
  const run = {tenantId:'t', workspaceId:'w', kind:'run', id:'r1', version:'1'};
  const figure = {data:[{type:'bar', x:['jan', 'fev'], y:[3, 5]}], layout:{title:{text:'Retiradas "mensais"'}}};
  const plot = {cellId:'c2', run, attemptId:'a1', kind:'plotly', figure, truncated:false};
  const printed = {cellId:'c2', run, attemptId:'a1', kind:'text', text:'pronto\n', truncated:false};
  ok('NotebookOutputPage', {items:[printed, plot], nextCursor:null});
  assert.deepEqual(resultFrom([printed, plot]), {kind:'plotly', figures:[figure], text:'pronto\n'});
  assert.deepEqual(resultFrom([{...printed, kind:'error', text:'ValueError: x'}, plot]), {kind:'error', message:'ValueError: x'});
  const on = plotArguments(figure, {toolbar:true, text:'#11171c'});
  assert.deepEqual([on.data, on.layout.title, on.layout.paper_bgcolor, on.layout.font, on.config.displayModeBar, on.config.displaylogo], [figure.data, figure.layout.title, 'rgba(0,0,0,0)', {color:'#11171c'}, 'hover', false]);
  assert.equal(plotArguments(figure, {toolbar:false}).config.displayModeBar, false);
  assert.equal(plotArguments({data:[], layout:{paper_bgcolor:'#fff'}}).layout.paper_bgcolor, '#fff');
  // Nothing loaded from outside: maps without style or layers of another address, external images outside, topojson in the installation itself.
  const map = plotArguments({data:[{type:'scattermap', lat:[1], lon:[2]}], layout:{images:[{source:'https://example.invalid/logo.png'}, {source:'data:image/png;base64,AA=='}], mapbox:{style:'https://example.invalid/style.json', layers:[{source:'https://example.invalid/tiles.json'}, {source:{type:'FeatureCollection', features:[]}}]}}});
  assert.deepEqual([map.layout.map.style, map.layout.mapbox.style, map.layout.mapbox.layers.length, map.layout.images.map(i => i.source), map.config.topojsonURL], ['white-bg', 'white-bg', 1, ['data:image/png;base64,AA=='], '/assets/plotly-topojson/']);
  const html = spawnSync(process.execPath, ['--import', new URL('./loader/register.mjs', import.meta.url).href, '--input-type=module', '-e', `
    import {installDom} from './scripts/loader/dom-stub.mjs';
    installDom({hash: '#/'});
    const {outputBody} = await import('./src/components/editor-output.js');
    process.stdout.write(outputBody({status:'success', duration:12, result:${JSON.stringify(resultFrom([printed, plot]))}}));
  `], {encoding:'utf8', cwd:new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')});
  assert.equal(html.status, 0, html.stderr);
  assert.match(html.stdout, /<pre class="cell-output-text">pronto\n<\/pre>/);
  assert.match(html.stdout, /<div class="cell-output-plotly" data-plotly-slot data-figure="\{&quot;data&quot;:\[\{&quot;type&quot;:&quot;bar&quot;/);
  assert.match(html.stdout, /&quot;Retiradas \\&quot;mensais\\&quot;&quot;/);
  assert.match(html.stdout, /role="img" aria-label="Plotly chart"/);
});
test('tables of a SQL cell become catalog names', () => {
  assert.deepEqual(tableNames('select * from pedidos p join workspace.default.itens i on 1=1'), ['pedidos', 'workspace.default.itens']);
  assert.equal(qualified('pedidos'), 'workspace.default.pedidos');
  assert.equal(qualified('s.t'), 'workspace.s.t');
});
