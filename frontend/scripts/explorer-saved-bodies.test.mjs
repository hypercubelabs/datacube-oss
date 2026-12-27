// DAT-248 (front EXP): Object Explorer explorations, lists and folders stored on the server, sharing through the Kind exploration
// and Search around the set. The bodies follow the v1 contract and the orders take Idempotency-Key and If-Match.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
import {stateBody, explorationBody, changedBody, folderBody, aroundBody, aroundTargets, setKey, MAX_SET} from '../src/services/explorations-api.js';
import {permissionsRequest, levelsFor, levelLabel} from '../src/services/permissions-api.js';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict: false, allErrors: true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const valid = (name, value) => { const check = ajv.getSchema('datacube#/$defs/' + name); assert.ok(check(value), name + ': ' + JSON.stringify(check.errors)); };
const typeRef = {tenantId: 't', workspaceId: 'w', kind: 'object-type', id: 'Fotografia', version: 'v3'};
// The state as the guard screen (dx-explore snapshot), with the set of a Search around.
const screen = {q: 'corumbataí', mode: 'results', sel: ['FES-1'], filters: [{id: 'f1730000000000123', prop: 'situacao', op: 'is', value: 'Emprestado'}, {id: 'f2', prop: 'valor', op: 'between', value: '10|20'}],
  charts: [{prop: 'acervo', metric: 'count'}, {prop: 'acervo', metric: 'sum:valor'}], base: {ids: ['Fotografia:FES-1', 'Fotografia:FES-2', 'Fotografia:FES-1'], label: 'Fotografias ligadas a 2 unidades (unidade)', from: 'Unidade'}};

test('the state of the exploration turns ObjectExplorationState: search, mode, filters, graphics and set of departure, without selection', () => {
  const body = stateBody(screen);
  valid('ObjectExplorationState', body);
  assert.equal(body.sel, undefined);
  assert.deepEqual(body.base.ids, ['Fotografia:FES-1', 'Fotografia:FES-2']);
  assert.deepEqual(body.charts.map(c => c.metric), ['count', 'sum:valor']);
  assert.equal(body.mode, 'results');
  valid('ObjectExplorationState', stateBody({q: 'x'.repeat(400), filters: [], charts: [], base: null}));
  assert.equal(stateBody({q: 'x'.repeat(400)}).q.length, 256);
});

test('save exploration, save list and rename send ObjectExplorationRequest; empty name, empty list and large set are rejected before', () => {
  const exploration = explorationBody({kind: 'exploration', name: '  Emprestadas  ', typeId: 'Fotografia', folderId: '', state: screen});
  valid('ObjectExplorationRequest', exploration);
  assert.deepEqual([exploration.name, exploration.folderId, exploration.objectIds], ['Emprestadas', null, []]);
  const list = explorationBody({kind: 'list', name: 'Para restauro', typeId: 'Fotografia', folderId: 'folder-1', state: {...screen, filters: [], base: null}, objectIds: ['Fotografia:FES-1', 'Fotografia:FES-1', 'Fotografia:FES-9']});
  valid('ObjectExplorationRequest', list);
  assert.deepEqual(list.objectIds, ['Fotografia:FES-1', 'Fotografia:FES-9']);
  assert.throws(() => explorationBody({kind: 'exploration', name: '   ', typeId: 'Fotografia', state: screen}));
  assert.throws(() => explorationBody({kind: 'exploration', name: 'x'.repeat(121), typeId: 'Fotografia', state: screen}));
  assert.throws(() => explorationBody({kind: 'list', name: 'Vazia', typeId: 'Fotografia', state: screen, objectIds: []}));
  assert.throws(() => explorationBody({kind: 'list', name: 'Grande', typeId: 'Fotografia', state: screen, objectIds: Array.from({length: MAX_SET + 1}, (_, i) => 'Fotografia:' + i)}));
  const saved = {id: 'e1', ...list, ownerSubjectId: 'alice', owned: true, access: 'manage', revision: 4, createdAt: '2026-11-02T00:00:00Z', updatedAt: '2026-11-02T00:00:00Z'};
  valid('ObjectExploration', saved);
  const renamed = changedBody(saved, {name: 'Restauro 2026', folderId: null});
  valid('ObjectExplorationRequest', renamed);
  assert.deepEqual([renamed.name, renamed.folderId, renamed.objectIds], ['Restauro 2026', null, list.objectIds]);
  valid('ObjectExplorationFolderRequest', folderBody('  Empréstimos '));
  assert.throws(() => folderBody(' '));
});

test('Search around sends the current type and ids of the set; the answer becomes a target by link and direction, without the type link with itself', () => {
  const body = aroundBody(typeRef, ['Fotografia:FES-1', 'Fotografia:FES-2', 'Fotografia:FES-1']);
  valid('ObjectAroundRequest', body);
  assert.equal(body.type.version, 'current');
  assert.deepEqual(body.objectIds, ['Fotografia:FES-1', 'Fotografia:FES-2']);
  assert.throws(() => aroundBody(typeRef, []));
  const result = {links: [
    {relationType: 'unidade', direction: 'outgoing', typeId: 'Unidade', objectIds: ['Unidade:U1'], truncated: false},
    {relationType: 'fotografia', direction: 'incoming', typeId: 'Emprestimo', objectIds: ['Emprestimo:E1', 'Emprestimo:E2'], truncated: true},
  ], policyVersion: 'pv1'};
  valid('ObjectAroundResult', result);
  const links = [
    {id: 'Fotografia.unidade', key: 'unidade', from: 'Fotografia', to: 'Unidade'},
    {id: 'Emprestimo.fotografia', key: 'fotografia', from: 'Emprestimo', to: 'Fotografia'},
    {id: 'Fotografia.original', key: 'original', from: 'Fotografia', to: 'Fotografia'},
    {id: 'Fotografia.acervo', key: 'acervo', from: 'Fotografia', to: 'Acervo'},
  ];
  const targets = aroundTargets('Fotografia', links, result);
  assert.deepEqual(targets.map(g => [g.link.id, g.direction, g.typeId, g.ids.length, g.truncated]), [['Fotografia.unidade', 'outgoing', 'Unidade', 1, false], ['Emprestimo.fotografia', 'incoming', 'Emprestimo', 2, true]]);
  assert.notEqual(setKey('Fotografia', ['a', 'b']), setKey('Fotografia', ['a']));
});

test('Exploration Share uses permission dialog with Can view, Can edit and Can manage', () => {
  assert.deepEqual(levelsFor('exploration'), ['view', 'edit', 'manage']);
  assert.deepEqual(levelsFor('exploration').map(level => levelLabel(level, 'exploration')), ['Can view', 'Can edit', 'Can manage']);
  valid('PermissionsRequest', permissionsRequest('exploration', [{principal: {kind: 'human', id: 'bia'}, level: 'edit'}]));
  assert.throws(() => permissionsRequest('exploration', [{principal: {kind: 'human', id: 'bia'}, level: 'run'}]));
});

test('Explorer controls have left the locked list and no longer save in local document', () => {
  const routes = readFileSync(new URL('../src/pages/dx-routes.js', import.meta.url), 'utf8');
  const blocked = routes.slice(routes.indexOf('const BLOCKED_ACTIONS'), routes.indexOf(']);', routes.indexOf('const BLOCKED_ACTIONS')));
  for (const name of ['ExNew', 'ExSave', 'ExRename', 'ExDelete', 'ExFolderNew', 'ExFolderRename', 'ExFolderDel', 'ExShare', 'ExCompare', 'ExExport', 'ExChartAdd', 'ExChartEdit', 'ExChartDel', 'ExPivot']) assert.ok(!blocked.includes(`'${name}'`), name);
  const actions = readFileSync(new URL('../src/actions/dx-explorer.js', import.meta.url), 'utf8');
  assert.doesNotMatch(actions, /\bmutate\(|\bsave\('explorations'|\bremove\('explorations'|localStorage/);
  assert.match(actions, /explorationsApi\.create/);
  assert.match(actions, /openItemShare\(\{kind:'exploration'/);
});

test('the recording requests take Idempotency-Key, If-Match with the review and the body of the contract', async () => {
  const sent = [];
  const saved = {id: 'e1', kind: 'exploration', name: 'Emprestadas', typeId: 'Fotografia', folderId: null, state: stateBody(screen), objectIds: [], ownerSubjectId: 'alice', owned: true, access: 'manage', revision: 2, createdAt: '2026-11-02T00:00:00Z', updatedAt: '2026-11-02T00:00:00Z'};
  const folder = {id: 'folder-1', name: 'Empréstimos', revision: 1, createdAt: '2026-11-02T00:00:00Z', updatedAt: '2026-11-02T00:00:00Z'};
  globalThis.window = {addEventListener() {}, dispatchEvent() {}};
  globalThis.fetch = async (path, init = {}) => {
    if (path === '/auth/state') return {ok: true, status: 200, headers: new Headers(), json: async () => ({authenticated: false, setupRequired: false, recoveryRequired: false, csrfToken: 'c'.repeat(40)})};
    sent.push({path, init});
    if (init.method === 'DELETE') return {ok: true, status: 204, headers: new Headers(), json: async () => null};
    const read = init.method === 'GET';
    const body = path.startsWith('/v1/objects:around') ? {links: [], policyVersion: 'pv1'} : path.startsWith('/v1/object-exploration-folders') ? (read ? {items: [folder], nextCursor: null} : folder) : read ? {items: [saved], nextCursor: null} : saved;
    return {ok: true, status: init.method === 'POST' && !path.includes(':around') ? 201 : 200, headers: new Headers({etag: '"2"'}), json: async () => body};
  };
  await (await import('../src/real/auth.js')).initializeAuth();
  const {explorationsApi} = await import('../src/services/explorations-api.js');
  assert.deepEqual((await explorationsApi.list()).map(e => e.id), ['e1']);
  assert.deepEqual((await explorationsApi.folders()).map(f => f.id), ['folder-1']);
  await explorationsApi.create(explorationBody({kind: 'exploration', name: 'Emprestadas', typeId: 'Fotografia', state: screen}));
  await explorationsApi.update('e1', changedBody(saved, {name: 'Outra'}), 2);
  await explorationsApi.remove('e1', 3);
  await explorationsApi.createFolder('Empréstimos');
  await explorationsApi.renameFolder('folder-1', 'Restauro', 1);
  await explorationsApi.removeFolder('folder-1', 2);
  await explorationsApi.around(typeRef, ['Fotografia:FES-1']);
  const writes = sent.filter(call => call.init.method !== 'GET' && !call.path.includes(':around'));
  assert.deepEqual(writes.map(call => `${call.init.method} ${call.path} ${call.init.headers['If-Match'] ?? '-'}`), [
    'POST /v1/object-explorations -', 'PUT /v1/object-explorations/e1 "2"', 'DELETE /v1/object-explorations/e1 "3"',
    'POST /v1/object-exploration-folders -', 'PUT /v1/object-exploration-folders/folder-1 "1"', 'DELETE /v1/object-exploration-folders/folder-1 "2"',
  ]);
  for (const call of writes) assert.match(call.init.headers['Idempotency-Key'], /^[0-9a-f-]{36}$/);
  valid('ObjectExplorationRequest', JSON.parse(writes[0].init.body));
  valid('ObjectExplorationRequest', JSON.parse(writes[1].init.body));
  valid('ObjectExplorationFolderRequest', JSON.parse(writes[3].init.body));
  const around = sent.find(call => call.path === '/v1/objects:around');
  assert.equal(around.init.method, 'POST');
  assert.equal(around.init.headers['Idempotency-Key'], undefined);
  valid('ObjectAroundRequest', JSON.parse(around.init.body));
  assert.ok(sent.filter(call => call.init.method === 'GET').every(call => /[?&]limit=100/.test(call.path)));
});

test('On-screen: Save, Save as list, Rename, Delete, folders, Share and Search around connected to the server, without off control', () => {
  const run = spawnSync(process.execPath, ['--import', new URL('./loader/register.mjs', import.meta.url).href, new URL('./explorer-saved-probe.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')], {encoding: 'utf8', timeout: 60000});
  assert.equal(run.status, 0, run.stdout + run.stderr);
});
