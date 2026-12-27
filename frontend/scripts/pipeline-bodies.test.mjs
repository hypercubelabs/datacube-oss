// Focal check: the bodies of the ETL pipeline screens match the v1 schemas (DeclarativePipelineRequest, DeclarativeUpdateRequest,
// DeclarativeCommand) and what the server answers (pipeline, update, events, graph) is read as the screens expect.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {definitionBody, updateBody, draftFrom, columnsFromSql, columnsFromText, columnsText, tableRefs, dependsOn, detectColumns, pipelineError, runtimeRef, stateLabel, strategyLabel, duration, updateEnded, DEFAULT_BUDGET} from '../src/services/declarative-pipelines.js';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict:false, allErrors:true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const ok = (name, body) => { const check = ajv.getSchema('datacube#/$defs/' + name); assert.ok(check(body), JSON.stringify(check.errors)); };
const principal = {tenantId:'installation', workspaceId:'default'};
const sources = [
  {id:'a', name:'teste_a', sql:'SELECT 1 AS n', columns:[{name:'n', type:'integer', nullable:false}]},
  {id:'b', name:'teste_b', sql:'SELECT n + 1 AS n FROM teste_a', columns:[{name:'n', type:'integer', nullable:false}]},
];

test('saving sends a body that matches DeclarativePipelineRequest, with the dependencies read from the SQL', () => {
  const body = definitionBody({name:' teste-pipeline ', catalog:'workspace', schema:'default', sources}, principal);
  ok('DeclarativePipelineRequest', body);
  assert.equal(body.name, 'teste-pipeline');
  assert.deepEqual(body.sources[1].dependsOn, ['teste_a']);
  assert.deepEqual(body.runtime, runtimeRef(principal));
  assert.equal(body.dialect, 'sqlite');
  assert.equal(body.mode, 'triggered');
});
test('inputs that follow the latest snapshot of a table match the contract', () => {
  const snapshot = {resource:{tenantId:'t', workspaceId:'w', kind:'dataset', id:'d1', version:'v2'}, snapshotId:'snapshot-1', digest:'sha256:' + 'a'.repeat(64)};
  const body = definitionBody({name:'p', catalog:'workspace', schema:'default', sources:[sources[0]], inputsOf: () => [{alias:'pedidos', snapshot, followLatest:true}]}, principal);
  ok('DeclarativePipelineRequest', body);
});
test('the form refuses what the server would refuse', () => {
  assert.throws(() => definitionBody({name:'', catalog:'workspace', schema:'default', sources}, principal));
  assert.throws(() => definitionBody({name:'p', catalog:'work space', schema:'default', sources}, principal));
  assert.throws(() => definitionBody({name:'p', catalog:'workspace', schema:'default', sources:[]}, principal));
  assert.throws(() => definitionBody({name:'p', catalog:'workspace', schema:'default', sources:[sources[0], sources[0]]}, principal));
  assert.throws(() => definitionBody({name:'p', catalog:'workspace', schema:'default', sources:[{...sources[0], name:'1bad'}]}, principal));
  assert.throws(() => definitionBody({name:'p', catalog:'workspace', schema:'default', sources:[{...sources[0], columns:[{name:'n', type:'decimal', nullable:true}]}]}, principal));
  assert.throws(() => definitionBody({name:'p', catalog:'workspace', schema:'default', sources:[{...sources[0], columns:[]}]}, principal));
});
test('Run pipeline and Full refresh send DeclarativeUpdateRequest; Stop sends an empty command', () => {
  ok('DeclarativeUpdateRequest', updateBody(false));
  ok('DeclarativeUpdateRequest', updateBody(true));
  ok('DeclarativeCommand', {});
  assert.deepEqual(updateBody(undefined), {fullRefresh:false});
});
test('what the server answers is shown with its states, rows and durations', () => {
  const pipeline = {id:'p1', definition:definitionBody({name:'p', catalog:'workspace', schema:'default', sources}, principal), revision:1, createdBy:'sub', createdAt:'2026-10-24T00:00:00.000Z', updatedAt:'2026-10-24T00:00:00.000Z'};
  ok('DeclarativePipeline', pipeline);
  const draft = draftFrom(pipeline);
  assert.equal(draft.sources.length, 2);
  assert.equal(draft.sources[0].columns[0].type, 'integer');
  const update = {id:'u1', pipelineId:'p1', revision:1, fullRefresh:true, state:'completed', createdAt:'2026-10-24T00:00:00.000Z', finishedAt:'2026-10-24T00:00:20.000Z', failureCode:null, nodes:[{name:'teste_a', datasetId:'d1', runId:'r1', state:'completed', rowsWritten:1, durationMs:12807, snapshot:null}]};
  ok('DeclarativeUpdate', update);
  assert.ok(updateEnded(update) && !updateEnded({state:'running'}) && !updateEnded({state:'stopping'}));
  ok('DeclarativeEventPage', {items:[{sequence:1, updateId:'u1', node:null, state:'running', strategy:'lifecycle', timestamp:'2026-10-24T00:00:00.000Z'}], nextCursor:null});
  ok('DeclarativeGraph', {pipelineId:'p1', updateId:'u1', nodes:[{name:'teste_a', dependsOn:[], datasetId:'d1', state:'completed', rowsWritten:1, durationMs:12807}]});
  assert.equal(stateLabel('completed'), 'Completed');
  assert.equal(strategyLabel('unchanged_skip'), 'Unchanged, skipped');
  assert.equal(duration(12807), '12.8 s');
  assert.equal(duration(null), '—');
});
test('columns are detected from the SELECT list and edited as text', () => {
  assert.deepEqual(columnsFromSql("SELECT id, total AS amount, count(*) AS n, 'x,y' AS lit FROM t").map(c => c.name), ['id', 'amount', 'n', 'lit']);
  assert.deepEqual(columnsFromSql('SELECT 1 AS n').map(c => c.name), ['n']);
  const cols = columnsFromText('a integer, b string, c');
  assert.deepEqual(cols.map(c => c.type), ['integer', 'string', 'string']);
  assert.equal(columnsText(cols), 'a integer, b string, c string');
  assert.deepEqual(tableRefs('select * from a join workspace.default.b x on 1=1'), ['a', 'workspace.default.b']);
  assert.deepEqual(dependsOn('select * from a join b', ['a', 'b', 'c'], 'b'), ['a']);
});
test('the acervo split: one file per type reads the sheet by short or full name, with a decimal column', () => {
  const peso = {name:'peso_kg', type:'decimal', precision:18, scale:1, nullable:true};
  const files = [
    {id:'f', name:'fes_fotografias', sql:"SELECT numero_registro, peso_kg FROM workspace.default.fes_acervo WHERE tipo = 'Fotografia'", columns:[{name:'numero_registro', type:'string', nullable:false}, peso]},
    {id:'o', name:'fes_objetos', sql:"SELECT numero_registro, peso_kg FROM fes_acervo WHERE tipo = 'Objeto museológico'", columns:[{name:'numero_registro', type:'string', nullable:false}, peso]},
    {id:'p', name:'fes_pesados', sql:'SELECT numero_registro, peso_kg FROM workspace.default.fes_objetos WHERE peso_kg > 1', columns:[{name:'numero_registro', type:'string', nullable:false}, peso]},
  ];
  const body = definitionBody({name:'fes_acervo_por_tipo', catalog:'workspace', schema:'default', sources:files}, principal);
  ok('DeclarativePipelineRequest', body);
  assert.deepEqual(body.sources[0].outputSchema.columns[1], {name:'peso_kg', type:'decimal', nullable:true, precision:18, scale:1});
  // A file of this pipeline read by its full name is a dependency, not a catalog table.
  assert.deepEqual(body.sources.map(s => s.dependsOn), [[], [], ['fes_objetos']]);
  assert.deepEqual(draftFrom({definition:body}).sources[0].columns[1], peso);
  // The budget is the compact Python pool profile: 2 minutes, 256 MiB, 16 MiB of output.
  assert.deepEqual([body.budget.timeoutSeconds, body.budget.memoryBytes, body.budget.outputBytes], [120, 256 * 1024 ** 2, 16 * 1024 ** 2]);
  assert.equal(DEFAULT_BUDGET.cpuMillis, 60000);
  assert.throws(() => definitionBody({name:'p', catalog:'workspace', schema:'default', sources:[{...files[0], columns:[{name:'peso_kg', type:'decimal', precision:19, scale:1}]}]}, principal), /decimal\(p,s\) with p from 1 to 18/);
});
test('columns: decimal(p,s) in the text, CTE names are not tables, and types come from the tables read', () => {
  const cols = columnsFromText('numero_registro string, peso_kg decimal(18, 1), n');
  assert.deepEqual(cols[1], {name:'peso_kg', type:'decimal', nullable:true, precision:18, scale:1});
  assert.equal(columnsText(cols), 'numero_registro string, peso_kg decimal(18,1), n string');
  assert.deepEqual(tableRefs("WITH x AS (SELECT * FROM fes_acervo) SELECT * FROM x JOIN workspace.default.fes_unidades u ON 1 = 1 -- from y\nWHERE titulo <> 'from z'"), ['fes_acervo', 'workspace.default.fes_unidades']);
  const tables = [{names:['fes_acervo'], columns:[{name:'numero_registro', type:'string', nullable:false}, {name:'tipo', type:'string', nullable:true}, {name:'peso_kg', type:'decimal', precision:18, scale:1, nullable:true}]}];
  assert.deepEqual(detectColumns("SELECT * FROM workspace.default.fes_acervo WHERE tipo = 'Planta'", tables).map(c => columnsText([c])), ['numero_registro string', 'tipo string', 'peso_kg decimal(18,1)']);
  assert.deepEqual(detectColumns('SELECT numero_registro, peso_kg AS peso, ROUND(peso_kg, 1) AS r FROM fes_acervo', tables, [{name:'r', type:'decimal', precision:18, scale:1}]).map(c => columnsText([c])), ['numero_registro string', 'peso decimal(18,1)', 'r decimal(18,1)']);
});
test('a refusal shows the sentence the server wrote', () => {
  assert.equal(pipelineError({status:422, serverMessage:'fes_objetos.sql: column peso_kg comes from fes_acervo.peso_kg (decimal(18,1)), but is declared string.'}), 'fes_objetos.sql: column peso_kg comes from fes_acervo.peso_kg (decimal(18,1)), but is declared string.');
  assert.match(pipelineError({status:422}), /cannot run this definition/);
});

// DAT-278 (JOB-17/18/21/22): Dry run, Run file and table selection send the scope of the update; the chosen computer goes in the definition.
test('JOB-17/18/21/22: scope of the update and computer pipeline follow the contract', () => {
  ok('DeclarativeUpdateRequest', updateBody(false, {validateOnly: true}));
  assert.deepEqual(updateBody(true, {validateOnly: true}), {fullRefresh: false, validateOnly: true}, 'Dry run never records, not even full refresh');
  const file = updateBody(false, {refreshSelection: ['teste_b']});
  ok('DeclarativeUpdateRequest', file); assert.deepEqual(file, {fullRefresh: false, refreshSelection: ['teste_b']});
  const selection = updateBody(true, {refreshSelection: ['teste_a', 'teste_b', 'teste_a']});
  ok('DeclarativeUpdateRequest', selection); assert.deepEqual(selection.refreshSelection, ['teste_a', 'teste_b']);
  assert.throws(() => updateBody(false, {refreshSelection: []}), /at least one table/);
  assert.deepEqual(updateBody(true), {fullRefresh: true});
  const pooled = definitionBody({name: 'p', catalog: 'workspace', schema: 'default', sources, compute: {kind: 'pool', poolId: 'pool-7'}}, principal);
  ok('DeclarativePipelineRequest', pooled); assert.deepEqual(pooled.compute, {kind: 'pool', poolId: 'pool-7'});
  ok('DeclarativePipelineRequest', definitionBody({name: 'p', catalog: 'workspace', schema: 'default', sources, compute: {kind: 'serverless'}}, principal));
  const draft = draftFrom({id: 'p1', definition: pooled, revision: 1, createdBy: 's', createdAt: '2026-11-02T00:00:00.000Z', updatedAt: '2026-11-02T00:00:00.000Z'});
  assert.deepEqual(draft.compute, {kind: 'pool', poolId: 'pool-7'});
  const dry = {id: 'u2', pipelineId: 'p1', revision: 1, fullRefresh: false, validateOnly: true, state: 'completed', createdAt: '2026-11-02T00:00:00.000Z', finishedAt: '2026-11-02T00:00:00.000Z', failureCode: null, nodes: [{name: 'teste_a', datasetId: null, runId: null, state: 'completed', rowsWritten: null, durationMs: null, snapshot: null}]};
  ok('DeclarativeUpdate', dry);
  ok('DeclarativeEvent', {sequence: 2, updateId: 'u2', node: 'teste_a', state: 'skipped', strategy: 'not_selected', timestamp: '2026-11-02T00:00:00.000Z'});
  assert.equal(strategyLabel('not_selected'), 'Not selected, kept'); assert.equal(strategyLabel('validate'), 'Validated, nothing written');
});

import {pythonRefs, sourceRefs, fileOf, fileTemplate} from '../src/services/declarative-pipelines.js';
test('JOB-19: Python file goes as language python with code, dp.read read dependencies and accepted contract', () => {
  const code = 'from pyspark import pipelines as dp\n\n@dp.table\ndef totals():\n    # dp.read("ignored.in.comment")\n    return [{"n": len(dp.read("teste_a")) + len(dlt.read(\'workspace.default.orders\'))}]';
  assert.deepEqual(pythonRefs(code), ['teste_a', 'workspace.default.orders']);
  const python = {id: 'c', name: 'totals', language: 'python', sql: code, columns: [{name: 'n', type: 'integer', nullable: false}]};
  assert.deepEqual(sourceRefs(python), ['teste_a', 'workspace.default.orders']);
  assert.equal(fileOf(python), 'totals.py'); assert.equal(fileOf(sources[0]), 'teste_a.sql');
  const body = definitionBody({name: 'p', catalog: 'workspace', schema: 'default', sources: [...sources, python], inputsOf: source => source.name === 'totals' ? [{alias: 'orders', snapshot: {resource: {tenantId: 't', workspaceId: 'w', kind: 'dataset', id: 'd1', version: '1'}, snapshotId: 's1', digest: 'sha256:' + '1'.repeat(64)}, followLatest: true}] : []}, principal);
  ok('DeclarativePipelineRequest', body);
  const sent = body.sources.find(s => s.name === 'totals');
  assert.deepEqual([sent.language, sent.python, sent.sql, sent.dependsOn], ['python', code, undefined, ['teste_a']]);
  assert.equal(body.sources[0].language, undefined, 'SQL goes on without language');
  // Back from the server: the editor opens .py with code and language.
  const draft = draftFrom({id: 'p1', definition: body, revision: 1, createdBy: 's', createdAt: '2026-11-02T00:00:00.000Z', updatedAt: '2026-11-02T00:00:00.000Z'});
  assert.deepEqual([draft.sources[2].language, draft.sources[2].sql], ['python', code]);
  assert.throws(() => definitionBody({name: 'p', catalog: 'workspace', schema: 'default', sources: [{...python, sql: '  '}]}, principal), /totals\.py has no code/);
  assert.throws(() => definitionBody({name: 'p', catalog: 'workspace', schema: 'default', sources: [{...python, columns: []}]}, principal), /totals\.py needs its output columns/);
  // The initial code of a new file follows the language and passes through the contract conference.
  assert.match(fileTemplate('vendas', 'python'), /@dp\.table\ndef vendas\(\):/); assert.equal(fileTemplate('vendas', 'sql'), 'SELECT 1 AS example');
  ok('DeclarativePipelineRequest', definitionBody({name: 'p', catalog: 'workspace', schema: 'default', sources: [{...python, sql: fileTemplate('totals', 'python'), columns: [{name: 'example', type: 'integer', nullable: false}]}]}, principal));
});
test('JOB-22: Mode continuous goes in the definition, continuous update and new data event follow the contract', () => {
  const continuous = definitionBody({name: 'p', catalog: 'workspace', schema: 'default', mode: 'continuous', sources}, principal);
  ok('DeclarativePipelineRequest', continuous); assert.equal(continuous.mode, 'continuous');
  assert.equal(definitionBody({name: 'p', catalog: 'workspace', schema: 'default', sources}, principal).mode, 'triggered');
  assert.equal(draftFrom({id: 'p1', definition: continuous, revision: 1, createdBy: 's', createdAt: '2026-11-02T00:00:00.000Z', updatedAt: '2026-11-02T00:00:00.000Z'}).mode, 'continuous');
  const live = {id: 'u3', pipelineId: 'p1', revision: 4, fullRefresh: false, continuous: true, state: 'running', createdAt: '2026-11-02T00:00:00.000Z', finishedAt: null, failureCode: null, nodes: [{name: 'teste_a', datasetId: 'd', runId: null, state: 'pending', rowsWritten: null, durationMs: null, snapshot: null}]};
  ok('DeclarativeUpdate', live); assert.equal(updateEnded(live), false, 'continuous continues to be accompanied to the Stop');
  ok('DeclarativeEvent', {sequence: 9, updateId: 'u3', node: 'teste_a', state: 'pending', strategy: 'new_data', timestamp: '2026-11-02T00:00:00.000Z'});
  assert.equal(strategyLabel('new_data'), 'New data in an input table');
});


// Integrity: real action with CAS transport in memory and inert visual dependencies.
const saveWithRevision = scenario => JSON.parse(execFileSync(process.execPath,
  ['--max-old-space-size=128', '--experimental-vm-modules', fileURLToPath(new URL('./pipeline-save-probe.mjs', import.meta.url)), scenario],
  {encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'pipe']}));
test('Pipeline Save: outdated revision refuses writing and keeps both editions', () => {
  const out = saveWithRevision('conflict');
  assert.equal(out.serverName, 'Remote edit', 'the edit confirmed on the other tab cannot be deleted');
  assert.equal(out.serverRevision, 2); assert.equal(out.accepted, 0);
  assert.deepEqual(out.calls, [{id: 'pipeline-cas-proof', etag: '"1"'}]);
  assert.equal(out.draftName, 'Local edit'); assert.equal(out.savedName, 'Original');
  assert.equal(out.etag, '"1"'); assert.equal(out.dirty, true); assert.equal(out.busy, false);
  assert.equal(out.baselineAfter, out.baselineBefore); assert.match(out.error, /changed|updating/i);
});
test('Pipeline Save: current review confirms the edition and adopts new revision', () => {
  const out = saveWithRevision('success');
  assert.equal(out.serverName, 'Local edit'); assert.equal(out.serverRevision, 2); assert.equal(out.accepted, 1);
  assert.deepEqual(out.calls, [{id: 'pipeline-cas-proof', etag: '"1"'}]);
  assert.equal(out.savedName, 'Local edit'); assert.equal(out.draftName, 'Local edit');
  assert.equal(out.etag, '"2"'); assert.equal(out.dirty, false); assert.equal(out.busy, false); assert.equal(out.error, null);
  assert.notEqual(out.baselineAfter, out.baselineBefore);
});
