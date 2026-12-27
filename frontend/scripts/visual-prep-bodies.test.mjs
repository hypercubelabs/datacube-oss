// Visual data prep (DAT-281, VDP): the bodies that the screen sends match the v1 contracts (Import file, Schedule as job, Join,
// Combine and Code) and screen proof confirms the controls connected. The names of operators and texts come from the language catalog.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
import {visualPrepTask, visualPrepScheduleRequest, TASK_TYPE_OF} from '../src/services/job-bodies.js';
import {validateVisualDocument, codeAlias, codeColumns, MULTI_INPUT} from '../src/services/visual-prep-engine.js';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict: false, allErrors: true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const check = name => ajv.getSchema('datacube#/$defs/' + name);
const ok = (name, body) => { const v = check(name); assert.ok(v(body), JSON.stringify(v.errors)); };
const bad = (name, body) => assert.equal(check(name)(body), false, JSON.stringify(body));
const node = (id, type, config, name = id) => ({id, type, name, position: {x: 0, y: 0}, config});
const edge = (source, target) => ({id: `${source}-${target}`, source, target});

test('Schedule creates a job with a visual_preparation task and the form trigger', () => {
  const simple = visualPrepScheduleRequest({name: ' Vendas diário ', visualPreparationId: 'recipe-1', schedule: {scheduleType: 'Simple', interval: '2', unit: 'hours'}});
  ok('JobCreateRequest', simple);
  assert.deepEqual(simple.tasks, [{id: 'vendas-di-rio', kind: 'visual_preparation', visualPreparation: {id: 'recipe-1'}}]);
  assert.deepEqual(simple.schedule, {cron: '0 */2 * * *', timezone: 'UTC'}, 'horas viram cron, como no Jobs');
  const weekly = visualPrepScheduleRequest({name: 'x', visualPreparationId: 'recipe-1', schedule: {scheduleType: 'Simple', interval: '1', unit: 'weeks'}});
  ok('JobCreateRequest', weekly);
  assert.deepEqual(weekly.trigger, {kind: 'periodic', interval: 1, unit: 'weeks'});
  const cron = visualPrepScheduleRequest({name: 'x', visualPreparationId: 'recipe-1', schedule: {scheduleType: 'Advanced', cron: '0 6 * * 1-5'}});
  ok('JobCreateRequest', cron);
  assert.equal(cron.schedule.cron, '0 6 * * 1-5');
  assert.throws(() => visualPrepScheduleRequest({name: '', visualPreparationId: 'recipe-1', schedule: {scheduleType: 'Simple', interval: '1', unit: 'days'}}));
  assert.throws(() => visualPrepScheduleRequest({name: 'x', visualPreparationId: '', schedule: {scheduleType: 'Simple', interval: '1', unit: 'days'}}));
  assert.throws(() => visualPrepScheduleRequest({name: 'x', visualPreparationId: 'r', schedule: {scheduleType: 'Simple', interval: '0', unit: 'days'}}));
  // In Jobs editor the task keeps retries and notifications; Loop over this task does not apply.
  const task = visualPrepTask({id: 't', visualPreparationId: 'recipe-1', retries: {max: 2, minIntervalSeconds: 60, retryOnTimeout: false}, forEach: {inputs: ['a'], concurrency: 1}});
  ok('JobTask', task);
  assert.equal(task.forEach, undefined);
  assert.equal(TASK_TYPE_OF.visual_preparation, 'Visual data prep');
  bad('JobTask', {id: 't', kind: 'visual_preparation', visualPreparation: {id: 'recipe-1'}, parameters: {}});
});

test('Import file sends the name and text of .designer.ipynb; Export returns the reference Designer notebook', () => {
  ok('VisualPrepImportRequest', {fileName: 'Vendas.designer.ipynb', content: '{"nbformat":4}'});
  bad('VisualPrepImportRequest', {fileName: 'vendas.csv', content: '{}'});
  bad('VisualPrepImportRequest', {fileName: '../x.designer.ipynb', content: '{}'});
  bad('VisualPrepImportRequest', {fileName: 'x.designer.ipynb', content: 'x'.repeat(655361)});
  ok('VisualPrepImportRequest', {fileName: 'x.designer.ipynb', content: 'x'.repeat(655360)});
  const document = {nodes: [node('s', 'source', {sample: 'local-sample'})], edges: []};
  // R4D: Export saves the reference .designer.ipynb (one code cell per operator, YAML header); the old Datacube format only enters through Import.
  ok('VisualPrepImportRequest', {fileName: 'Vendas.designer.ipynb', content: JSON.stringify({nbformat: 4, nbformat_minor: 5, metadata: {datacube: {format: 'datacube.visual-data-prep', version: 1, name: 'Vendas', document}}, cells: []})});
  const cell = {cell_type: 'code', execution_count: null, metadata: {'application/vnd.databricks.v1+cell': {cellMetadata: {byteLimit: 2048000, rowLimit: 10000}, inputWidgets: {}, nuid: '90bdbbb9-dda0-454e-8f59-7a29a8be8191', showTitle: false, tableResultSettingsMap: {}, title: ''}}, outputs: [], source: ['"""\n', 'id: s\n', 'template: sql\n', 'templateVersion: "1.0.0"\n', 'name: s\n', 'position:\n', '  x: 0\n', '  y: 0\n', 'config:\n', '  query: SELECT 1 AS id\n', 'input: []\n', '"""\n', '\n', '# generated from the system']};
  const notebook = {cells: [cell], metadata: {'application/vnd.databricks.v1+notebook': {computePreferences: null, dashboards: [], inputWidgetPreferences: null, language: 'python', notebookMetadata: {}, notebookName: 'Vendas.designer.ipynb', widgets: {}}, language_info: {name: 'python'}}, nbformat: 4, nbformat_minor: 0};
  ok('VisualPrepNotebook', notebook);
  bad('VisualPrepNotebook', {nbformat: 4, nbformat_minor: 5, metadata: {datacube: {format: 'datacube.visual-data-prep', version: 1, name: 'Vendas', document}}, cells: []});
  bad('VisualPrepNotebook', {...notebook, cells: [{...cell, cell_type: 'markdown'}]});
});

test('Import file › As source: no-gotten connector, document with a Source per table and reference formats', async () => {
  const {ingestionApi} = await import('../src/services/ingestion-api.js');
  const {sourceFile, sourceTableName, sourcesDocument, SOURCE_ACCEPT} = await import('../src/services/visual-prep-sources.js');
  const columns = [{name: 'id', type: 'integer', key: false}, {name: 'city', type: 'string', key: false}];
  const {destination, ...spec} = ingestionApi.connectorSpec({name: sourceTableName('Vendas 2026.csv'), classification: 'internal', drift: 'reject', format: 'csv', delimiter: ',', decimal: '.', columns, catalog: 'workspace', schema: 'default'});
  assert.equal(spec.name, 'vendas_2026');assert.ok(destination);
  ok('ConnectorRequest', spec);
  const doc = sourcesDocument(['workspace.default.vendas_2026', 'workspace.default.clientes']);
  ok('VisualPrepRequest', {name: 'New visual data prep', document: doc});
  assert.deepEqual(validateVisualDocument(doc).nodes.map(n => n.config.sample), ['workspace.default.vendas_2026', 'workspace.default.clientes']);
  // CSV (and TSV), JSON and Excel, such as As source of the reference; PDF and the rest are refused before sending.
  for (const name of ['a.csv', 'a.tsv', 'a.json', 'a.jsonl', 'a.xlsx']) assert.ok(sourceFile(new File(['x'], name)).format);
  assert.equal(sourceFile(new File(['x'], 'a.tsv')).delimiter, '\t');
  for (const name of ['a.pdf', 'a.xml', 'a.parquet', 'a.xls', 'a.txt']) assert.throws(() => sourceFile(new File(['x'], name)));
  assert.throws(() => sourceFile(new File([], 'vazio.csv')));
  assert.ok(!/pdf/i.test(SOURCE_ACCEPT));
});

test('Join, Combine and Code: the screen document is accepted by the contract and local validation', () => {
  const doc = {nodes: [node('a', 'source', {sample: 'local-sample'}, 'Source'), node('b', 'source', {sample: 'local-sample'}, 'Regions'),
    node('j', 'join', {joinType: 'left', leftKeys: ['region'], rightKeys: ['region'], matchCase: false}),
    node('c', 'combine', {operation: 'union', strategy: 'all', byName: true, allowMissing: true}),
    node('k', 'sql', {sql: 'SELECT region, count(*) AS n FROM source GROUP BY region', columns: [{name: 'region', type: 'string'}, {name: 'n', type: 'integer'}]}, 'Code')],
  edges: [edge('a', 'j'), edge('b', 'j'), edge('a', 'c'), edge('b', 'c'), edge('a', 'k')]};
  ok('VisualPrepDocument', doc);
  validateVisualDocument(doc);
  assert.deepEqual(MULTI_INPUT, {join: 2, combine: 8, sql: 8});
  assert.equal(codeAlias('Aggregate 2'), 'aggregate_2');
  assert.deepEqual(codeColumns([{name: 'n', type: 'integer'}]), {columns: [{name: 'n', type: 'integer'}]});
  bad('VisualPrepDocument', {...doc, nodes: doc.nodes.map(n => n.id === 'k' ? {...n, config: {sql: 'x'.repeat(8001)}} : n)});
});

test('On screen: Import file, Export, Schedule, favorite and Join / Combine / Code on, without control off', () => {
  const run = spawnSync(process.execPath, ['--import', new URL('./loader/register.mjs', import.meta.url).href, new URL('./visual-prep-probe.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')], {encoding: 'utf8', timeout: 60000});
  assert.equal(run.status, 0, run.stdout + run.stderr);
});
