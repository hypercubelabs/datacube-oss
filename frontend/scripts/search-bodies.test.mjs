// The search request carries only the documented parameters, and the rows the screens read come from SearchPage items.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {searchParams, rowOf, hrefFor, typeLabel, serverTypes, supportedType, SERVER_TYPES} from '../src/services/search-api.js';
import {tagFilterValue} from '../src/services/asset-facets.js';
import {MORE_TYPES} from '../src/services/search-filters.js';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const openapi = JSON.parse(readFileSync(new URL('../../contracts/v1/openapi.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict: false, allErrors: true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const ref = (kind, id) => ({tenantId: 'installation', workspaceId: 'default', kind, id, version: 'r1'});
const item = (kind, id, name, extra = {}) => ({resource: ref(kind === 'dashboard' ? 'app' : kind, id), title: name, snippet: kind, kind, name, path: null, ...extra});

test('parameters are the documented ones and respect the limits', () => {
  const allowed = new Set(openapi.paths['/v1/search'].get.parameters.map(p => p.name).concat(['q', 'cursor', 'limit']));
  const params = searchParams({query: ' pedidos ', types: ['Table', 'Notebook', 'Object type'], owner: 'u1', after: '2026-10-01', before: '2026-10-24', mode: 'prefix', sort: 'title', cursor: 'abc', limit: 500});
  for (const key of params.keys()) assert.ok(allowed.has(key), key);
  assert.equal(params.get('q'), 'pedidos');
  assert.equal(params.get('types'), 'table,notebook,object-type');
  assert.equal(params.get('updatedAfter'), '2026-10-01T00:00:00.000Z');
  assert.equal(params.get('updatedBefore'), '2026-10-24T23:59:59.999Z');
  assert.equal(params.get('mode'), 'prefix');
  assert.equal(params.get('sort'), 'title');
  assert.equal(params.get('limit'), '200');
  assert.equal(searchParams({}).has('scope'), false);
  assert.equal(searchParams({scope: 'all'}).get('scope'), 'all');
  assert.equal(searchParams({scope: 'current'}).get('scope'), 'current');
  assert.throws(() => searchParams({scope: 'ws-1'}));
  assert.equal(searchParams({}).has('q'), false);
  assert.equal(searchParams({query: '   '}).has('q'), false);
  assert.throws(() => searchParams({query: 'x'.repeat(257)}));
  assert.equal(searchParams({types: ['Apps']}).has('types'), false);
  // Object Explorer only asks for objects, by the server type; malformed type does not.
  assert.equal(searchParams({query: 'corumbatai', kinds: ['object'], mode: 'prefix'}).get('types'), 'object');
  assert.equal(searchParams({types: ['Table'], kinds: ['object', 'Bad Kind']}).get('types'), 'table,object');
  const groups=searchParams({owners:['ana','bob'],certifications:['certified','deprecated'],domains:['Finance,Sales','Ops'],locations:['workspace'],tagAny:['domain\\:finance','key:value,with,commas']});
  assert.deepEqual(groups.getAll('domains'),['Finance,Sales','Ops']);assert.deepEqual(groups.getAll('owners'),['ana','bob']);
  assert.deepEqual(groups.getAll('tagAny'),['domain\\:finance','key:value,with,commas']);
  assert.equal(tagFilterValue('domain:finance'),'domain\\:finance');
  assert.equal(tagFilterValue('key',''),'key:');
  assert.equal(tagFilterValue('path\\name','approved:yes'),'path\\\\name:approved\\:yes');
  for(const key of groups.keys())assert.ok(allowed.has(key),key);
  for(const request of [{owners:'ana'},{owners:Array(21).fill('ana')},{tagAny:['bad\u0000']},{domains:[{}]}])assert.throws(()=>searchParams(request));
});
test('every type of the contract has a screen label and the unknown ones are not sent', () => {
  // DAT-248 (SRH-02): file, function, pipeline, visual preparation and Tess Agent are already in the index and open on a Datacube screen.
  assert.equal(supportedType('Migration Project'), true);
  assert.equal(hrefFor({kind: 'migration-project', resource: {kind: 'migration-project', id: 'm1'}}), '#/migration-project?project=m1');
  assert.deepEqual([...SERVER_TYPES].sort(), ['alert', 'catalog', 'action-type', 'dashboard', 'folder', 'job', 'notebook', 'object-type', 'query', 'schema', 'table', 'volume', 'file', 'function', 'pipeline', 'visual-prep', 'tess_agent', 'git-folder', 'metric_view', 'model', 'migration-project', 'hosted_app'].sort());
  assert.equal(supportedType('Table'), true);
  assert.equal(supportedType('Connection'), false);
  assert.deepEqual(serverTypes(['Table', 'Connection']), ['table']);
});
test('DAT-248 (SRH-02): Apps in More types goes to the server like hosted_app and the option is not disabled', () => {
  const apps = MORE_TYPES.find(([label]) => label === 'Apps');
  assert.ok(apps);
  assert.equal(supportedType(apps[1]), true);
  assert.deepEqual(serverTypes([apps[1]]), ['hosted_app']);
  assert.equal(searchParams({types: [apps[1]]}).get('types'), 'hosted_app');
  assert.equal(typeLabel('hosted_app'), 'App');
  assert.equal(typeLabel('app'), 'App');
});
test('items match SearchPage and open in the right place', () => {
  const page = {items: [item('dataset', 'd1', 'pedidos', {path: 'workspace.default'}), item('notebook', 'n1', 'Analise', {ownerSubjectId: 'u1', updatedAt: '2026-10-24T10:00:00.000Z'}), item('query', 'q1', 'Q'), item('dashboard', 'a1', 'Painel'), item('alert', 'al1', 'A'), item('job', 'j1', 'J'), item('volume', 'v1', 'V'), item('folder', 'f1', 'F'), item('catalog', 'c1', 'workspace'), item('schema', 's1', 'default', {path: 'workspace'}), item('object-type', 'pedidos', 'pedidos'), item('object', 'pedidos:P001', 'pedidos P001'), item('action-type', 'x', 'X')],
    page: {nextCursor: null, filterDigest: 'sha256:' + 'a'.repeat(64), order: 'title:asc', expiresAt: '2026-10-24T11:00:00.000Z', limit: 20, partial: false}, policyVersion: 'p1'};
  assert.ok(ajv.getSchema('datacube#/$defs/SearchPage')(page), JSON.stringify(ajv.getSchema('datacube#/$defs/SearchPage').errors));
  const hrefs = page.items.map(i => hrefFor(i));
  assert.deepEqual(hrefs.slice(0, 8), ['#/catalog?table=workspace.default.pedidos', '#/editor?id=nb-n1', '#/editor?id=q1', '#/dashboards?id=a1', '#/alerts?id=al1', '#/jobs-and-pipelines?id=j1', '#/catalog?volume=v1', '#/workspace?folder=f1']);
  assert.equal(hrefs[8], '#/catalog?catalog=workspace');
  // Schema opens by full name, in the format that the Catalog reads (#/catalog?schema=catalogo.schema).
  assert.equal(hrefs[9], '#/catalog?schema=workspace.default');
  assert.equal(hrefs[11], '#/object/pedidos/P001');
  assert.equal(hrefs[12], '#/actions?a=x');
  // Workshop opens the module and Quiver opens the analysis (not the list #/apps); interface, automation and type of action open the item itself.
  assert.equal(hrefFor(item('app', 'w1', 'Módulo')), '#/workshop?mode=app&id=w1');
  assert.equal(hrefFor({...item('analysis', 'qv1', 'Análise'), resource: ref('app', 'qv1')}), '#/quiver?open=qv1');
  assert.equal(hrefFor(item('hosted_app', 'h1', 'meu-app')), '#/apps/meu-app');
  assert.equal(typeLabel('hosted_app'), 'App');
  assert.deepEqual(searchParams({kinds: ['hosted_app']}).get('types'), 'hosted_app');
  assert.equal(hrefFor(item('object-interface', 'endereco', 'Endereço')), '#/ontology?view=interface&id=endereco');
  assert.equal(hrefFor(item('automation', 'au1', 'Aviso')), '#/automate?id=au1');
  assert.equal(rowOf(item('analysis', 'qv1', 'Análise')).type, 'App');
  const row = rowOf(page.items[1]);
  assert.equal(row.type, 'Notebook');
  assert.equal(row.modified, '2026-10-24T10:00:00.000Z');
  assert.equal(row.kind, 'listing');
});

test('DAT-248 (SRH-01, SRH-02): certification goes to the server and new types open on the right screen', () => {
  assert.equal(searchParams({certification: 'certified'}).get('certification'), 'certified');
  assert.equal(searchParams({certification: 'deprecated'}).get('certification'), 'deprecated');
  assert.equal(searchParams({certification: 'outro'}).has('certification'), false);
  assert.equal(searchParams({types: ['Visual data prep', 'Pipeline', 'Function', 'File', 'Tess Agent']}).get('types'), 'visual-prep,pipeline,function,file,tess_agent');
  assert.equal(hrefFor(item('visual-prep', 'vp1', 'Limpeza', {resource: ref('pipeline', 'vp1')})), '#/visual-data-prep?id=vp1');
  assert.equal(hrefFor(item('pipeline', 'p1', 'ETL')), '#/jobs-and-pipelines?pipeline=p1');
  assert.equal(hrefFor(item('function', 'workspace.default.soma', 'soma')), '#/catalog?function=workspace.default.soma');
  assert.equal(hrefFor(item('tess_agent', 'g1', 'Agente')), '#/genie-agents?id=g1');
  assert.equal(rowOf(item('visual-prep', 'vp1', 'Limpeza', {resource: ref('pipeline', 'vp1')})).type, 'Visual data prep');
});
test('DAT-248 (SRH-03): Recents opens Hosted App, experiment, model and function on their screens', async () => {
  const {destination, row} = await import('../src/services/activity-api.js');
  const at = '2026-11-02T10:00:00.000Z';
  const activity = (kind, resource, id, name, path = null) => ({resource: ref(resource, id), kind, title: name, name, path, favorite: false, at});
  assert.equal(destination(activity('experiment', 'experiment', 'e1', 'churn', '/Users/a/churn')), '#/experiments?id=e1');
  assert.equal(destination(activity('model', 'model', 'm1', 'previsao', 'workspace.default.previsao')), '#/models?id=m1');
  assert.equal(destination(activity('function', 'function', 'workspace.default.soma', 'soma', 'workspace.default')), '#/catalog?function=workspace.default.soma');
  assert.equal(destination(activity('hosted_app', 'hosted_app', '3db5e1cb-13e0-4b3b-bd2e-64f30d271a78', 'finance-app')), '#/apps/finance-app');
  assert.deepEqual([row(activity('experiment', 'experiment', 'e1', 'churn')).resource.type, row(activity('model', 'model', 'm1', 'p')).resource.type, row(activity('function', 'function', 'a.b.c', 'c')).resource.type], ['Experiment', 'Model', 'Function']);
  for (const kind of ['hosted_app', 'experiment', 'model', 'function']) assert.ok(schema.$defs.ActivityItem.properties.kind.enum.includes(kind), kind);
});
test('DAT-248 (SRH-03): All recent types that Datacube has are in the Type filter, open on the screen itself and filter only the type itself', async () => {
  const {destination, row, RECENT_TYPES, SUPPORTED_TYPES, resourceKindOf, activityApi, recents} = await import('../src/services/activity-api.js');
  const at = '2026-11-10T10:00:00.000Z';
  const kinds = {metric_view: 'Metric view', table: 'Table', query: 'Query', run: 'Run', schema: 'Schema', catalog: 'Catalog', folder: 'Folder', notebook: 'Notebook', dashboard: 'Dashboard', alert: 'Alert', job: 'Job', genie_agent: 'Tess Agent', pipeline: 'ETL Pipeline', volume: 'Volume', file: 'File', function: 'Function', experiment: 'Experiment', model: 'Model', hosted_app: 'App', visual_preparation: 'Visual data prep', 'migration-project': 'Migration Project', connector: 'Ingestion pipeline', serving_endpoint: 'Serving endpoint'};
  for (const [kind, type] of Object.entries(kinds)) {
    const item = {resource: ref(resourceKindOf(kind), 'x1'), kind, title: 'a.b.c', name: 'c', path: 'a.b', favorite: false, at};
    assert.equal(row(item).resource.type, type, kind);
    assert.ok(SUPPORTED_TYPES.includes(type), `${type} connected to filter`);
    assert.ok(RECENT_TYPES.some(([, value]) => value === type), `${type} is on the Type menu`);
    if (kind !== 'run') assert.notEqual(destination(item), '#/runs?id=x1', `${kind} opens on the screen itself`);
  }
  // Only Libraries remains offline: Datacube does not have library as an open object (runtime ones are a fixed version list).
  assert.deepEqual(RECENT_TYPES.map(([, type]) => type).filter(type => !SUPPORTED_TYPES.includes(type)).sort(), ['Library']);
  // The filter acts on the loaded list and leaves only the chosen type.
  const page = [['table', 'dataset', 't1'], ['folder', 'folder', 'f1'], ['connector', 'connector', 'c1'], ['visual_preparation', 'pipeline', 'v1'], ['serving_endpoint', 'serving_endpoint', 'e1']].map(([kind, resource, id]) => ({resource: ref(resource, id), kind, title: id, name: id, path: null, favorite: false, at}));
  const original = activityApi.recents;
  activityApi.recents = async () => page;
  try {
    for (const [type, id] of [['Folder', 'f1'], ['Ingestion pipeline', 'c1'], ['Visual data prep', 'v1'], ['Serving endpoint', 'e1'], ['Table', 't1']]) assert.deepEqual((await recents.load({types: [type]})).map(item => item.resource.id), [id], type);
  } finally { activityApi.recents = original; }
  // Each opening saves the right resource to the server.
  const src = await import('node:fs/promises');
  const read = async file => src.readFile(new URL('../src/actions/' + file, import.meta.url), 'utf8');
  for (const [file, call] of [['ingestion.js', "activityApi.record('connector'"], ['workspace.js', "activityApi.record('folder'"], ['visual-data-prep.js', "activityApi.record('pipeline'"], ['workshop-real.js', "activityApi.record('app'"], ['quiver-real.js', "activityApi.record('app'"], ['serving-real.js', "activityApi.record('serving_endpoint'"]]) assert.ok((await read(file)).includes(call), `${file} records opening`);
});
test('DAT-248 (SRH-01..05): Search screen, Recents and Home connected to the server', async () => {
  const {spawnSync} = await import('node:child_process');
  const run = spawnSync(process.execPath, ['--import', new URL('./loader/register.mjs', import.meta.url).href, new URL('./search-home-probe.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')], {encoding: 'utf8', timeout: 60000});
  assert.equal(run.status, 0, run.stderr + run.stdout);
  assert.match(run.stdout, /search home ok/);
});
