// Screen Test (Node with minimum DOM) of Object Explorer saved holdings (DAT-248, EXP): home page with server folders, linked
// controls (without "Not available"), Save, Save as list, Rename, Delete, folders, Share by permission dialog, Search around and
// export over the set. API is replaced by a fake that guards what it received. Rounded by explorer-saved-bodies.test.mjs.
import {installDom} from './loader/dom-stub.mjs';
installDom({hash: '#/explorer'});
const base = new URL('../src/', import.meta.url).href;
const {S} = await import(base + 'core/store.js');
const {sessionInfo} = await import(base + 'core/session-info.js');
sessionInfo.set({email: 'a@b.co', principal: {workspaceId: 'w', subjectId: 's', tenantId: 't'}, logout() {}});
await import(base + 'product/boot.js');
await new Promise(resolve => setTimeout(resolve, 80));
const failures = [];
const expect = (ok, text) => { if (!ok) failures.push(text); };
const real = await import(base + 'services/dx-real.js');
const routes = await import(base + 'pages/dx-routes.js');
const {DX} = await import(base + 'data/dx-lumina.js');
const {EXA} = await import(base + 'actions/dx-explorer.js');
const {xs} = await import(base + 'services/dx-explore.js');
const {explorationsApi} = await import(base + 'services/explorations-api.js');
const ref = (kind, id, version = 'v1') => ({tenantId: 't', workspaceId: 'w', kind, id, version});
const prop = (name, type, extra = {}) => ({name, type, nullable: true, owner: 'source', displayName: '', ...extra});
const projection = {strategy: 'materialized', dataset: 'ds', watermark: '2026-11-02T00:00:00Z', snapshot: 's1'};
const fotografia = {id: 'Fotografia', version: 'v2', ref: ref('object-type', 'Fotografia', 'v2'), identifier: 'registro', titleProperty: 'titulo', pluralName: 'Fotografias', interfaces: [], objectCount: 3, projection,
  relations: [{name: 'unidade', target: 'Unidade', cardinality: 'one', onDelete: 'restrict'}],
  properties: [prop('registro', 'string', {nullable: false}), prop('titulo', 'string'), prop('situacao', 'string'), prop('unidade', 'string')], raw: {}};
const unidade = {id: 'Unidade', version: 'v1', ref: ref('object-type', 'Unidade'), identifier: 'codigo', titleProperty: 'nome', pluralName: 'Unidades', interfaces: [], objectCount: 2, projection, relations: [],
  properties: [prop('codigo', 'string', {nullable: false}), prop('nome', 'string')], raw: {}};
real.setRealTypes([fotografia, unidade]);
const row = (type, key, properties) => ({id: `${type}:${key}`, state: 'fresh', revision: 1, properties});
real.setRealObjects('Fotografia', {rows: [
  row('Fotografia', 'FES-1', {registro: 'FES-1', titulo: 'Casa de máquinas', situacao: 'Emprestado', unidade: 'U1'}),
  row('Fotografia', 'FES-2', {registro: 'FES-2', titulo: 'Barragem', situacao: 'Emprestado', unidade: 'U2'}),
  row('Fotografia', 'FES-3', {registro: 'FES-3', titulo: 'Vila operária', situacao: 'No acervo', unidade: 'U1'}),
]});
real.setRealObjects('Unidade', {rows: [row('Unidade', 'U1', {codigo: 'U1', nome: 'Corumbataí'}), row('Unidade', 'U2', {codigo: 'U2', nome: 'Jaguari'})]});

// False API: guard orders and respond as the server (review goes up to each recording).
const calls = [];
let store = [], folders = [{id: 'folder-1', name: 'Empréstimos', revision: 1, createdAt: '2026-11-02T00:00:00Z', updatedAt: '2026-11-02T00:00:00Z'}], next = 1;
const stamp = {createdAt: '2026-11-02T00:00:00Z', updatedAt: '2026-11-02T00:00:00Z'};
Object.assign(explorationsApi, {
  list: async () => store.map(e => ({...e})),
  folders: async () => folders.map(f => ({...f})),
  async create(body) { calls.push(['create', body]); const e = {id: `e${next++}`, ...body, ownerSubjectId: 's', owned: true, access: 'manage', revision: 1, ...stamp}; store.unshift(e); return {...e}; },
  async update(id, body, revision) { calls.push(['update', id, body, revision]); const at = store.findIndex(e => e.id === id); store[at] = {...store[at], ...body, revision: store[at].revision + 1}; return {...store[at]}; },
  async remove(id, revision) { calls.push(['remove', id, revision]); store = store.filter(e => e.id !== id); },
  async createFolder(name) { calls.push(['createFolder', name]); const f = {id: `folder-${next++}`, name, revision: 1, ...stamp}; folders.push(f); return f; },
  async renameFolder(id, name, revision) { calls.push(['renameFolder', id, name, revision]); const f = folders.find(x => x.id === id); f.name = name; f.revision++; return {...f}; },
  async removeFolder(id, revision) { calls.push(['removeFolder', id, revision]); folders = folders.filter(f => f.id !== id); store = store.map(e => e.folderId === id ? {...e, folderId: null, revision: e.revision + 1} : e); },
  async around(typeRef, ids) { calls.push(['around', typeRef, ids]); return {links: [{relationType: 'unidade', direction: 'outgoing', typeId: 'Unidade', objectIds: ['Unidade:U1', 'Unidade:U2'], truncated: false}], policyVersion: 'pv1'}; },
});
const settle = () => new Promise(resolve => setTimeout(resolve, 20));
const dialog = async vals => { const g = DX.ui.dlg; expect(!!g, 'no dialog opened'); if (!g) return 'no dialog'; if (g.vals) Object.assign(g.vals, vals); const out = await g.run(g.vals); DX.ui.dlg = null; return out; };
const disabled = (html, action) => new RegExp(`disabled aria-disabled="true" title="Not available[^"]*" data-a="${action}"`).test(html);
const page = params => { S.ui.route = 'explorer'; S.ui.params = params; return routes.dxPage('explorer'); };

real.setRealExplorations([], folders);
{
  const html = page({t: 'Fotografia'});
  for (const action of ['dxExSave', 'dxExShare', 'dxExCompare', 'dxExExport', 'dxExNew', 'dxExChartAdd', 'dxExChartEdit']) expect(html.includes(`data-a="${action}"`) && !disabled(html, action), `${action} is missing or still disabled`);
}
// Save: POST with screen status; the exploration appears on the home page, inside the chosen folder.
{
  page({t: 'Fotografia'});
  const st = xs('Fotografia');
  st.filters = [{id: 'f1', prop: 'situacao', op: 'is', value: 'Emprestado'}];
  st.charts = [{prop: 'situacao', metric: 'count'}];
  EXA.dxExSave({dataset: {type: 'Fotografia'}});
  expect(await dialog({name: 'Emprestadas', folder: 'folder-1'}) === undefined, 'save failed');
  const [kind, body] = calls.at(-1);
  expect(kind === 'create' && body.kind === 'exploration' && body.folderId === 'folder-1' && body.state.filters[0].value === 'Emprestado' && body.state.charts[0].prop === 'situacao', 'save did not send the exploration: ' + JSON.stringify(calls.at(-1)));
  expect(S.ui.params.exp === 'e1', 'the saved exploration is not the open one');
  await real.setRealExplorations(await explorationsApi.list(), folders);
  const home = page({});
  expect(home.includes('Emprestadas') && home.includes('Empréstimos'), 'the saved exploration or its folder is not on the home page');
  for (const action of ['dxExFolderNew', 'dxExFolderRename', 'dxExFolderDel', 'dxExRename', 'dxExDelete', 'dxExShare']) expect(home.includes(`data-a="${action}"`) && !disabled(home, action), `${action} is missing or still disabled on the home page`);
  // Save again, open: update the same (PUT with revision).
  page({t: 'Fotografia', exp: 'e1'});
  EXA.dxExSave({dataset: {type: 'Fotografia'}});
  expect(await dialog({target: 'update', name: 'Emprestadas'}) === undefined, 'update failed');
  expect(calls.at(-1)[0] === 'update' && calls.at(-1)[1] === 'e1' && calls.at(-1)[3] === 1, 'save of an open exploration did not update it: ' + JSON.stringify(calls.at(-1)));
}
// Save as list: the server ids of all objects that marry.
{
  page({t: 'Fotografia'});
  await EXA.dxExSaveList({dataset: {type: 'Fotografia'}});
  expect(await dialog({name: 'Para restauro', folder: ''}) === undefined, 'save as list failed');
  const [, body] = calls.at(-1);
  expect(body.kind === 'list' && JSON.stringify(body.objectIds) === JSON.stringify(['Fotografia:FES-1', 'Fotografia:FES-2']) && body.state.filters.length === 0, 'the list does not keep the matching objects: ' + JSON.stringify(body));
}
// Rename and Delete: PUT and DELETE with revision; folders: create, rename and delete.
{
  real.setRealExplorations(await explorationsApi.list(), folders);
  const list = store.find(e => e.kind === 'list');
  EXA.dxExRename({dataset: {id: list.id}});
  expect(await dialog({name: 'Restauro 2026', folder: 'folder-1'}) === undefined, 'rename failed');
  expect(calls.at(-1)[0] === 'update' && calls.at(-1)[2].name === 'Restauro 2026' && calls.at(-1)[2].folderId === 'folder-1' && calls.at(-1)[2].objectIds.length === 2, 'rename did not keep the list: ' + JSON.stringify(calls.at(-1)));
  real.setRealExplorations(await explorationsApi.list(), folders);
  EXA.dxExDelete({dataset: {id: list.id}});
  expect(await dialog({}) === undefined && calls.at(-1)[0] === 'remove' && calls.at(-1)[2] === 2, 'delete did not send the revision: ' + JSON.stringify(calls.at(-1)));
  EXA.dxExFolderNew();
  expect(await dialog({name: 'empréstimos'}) !== undefined, 'a folder with the same name was accepted');
  EXA.dxExFolderNew();
  expect(await dialog({name: 'Restauro'}) === undefined && calls.at(-1)[0] === 'createFolder', 'new folder failed');
  await settle();
  EXA.dxExFolderRename({dataset: {name: 'Restauro'}});
  expect(await dialog({name: 'Restauro 2026'}) === undefined && calls.at(-1)[0] === 'renameFolder' && calls.at(-1)[3] === 1, 'rename folder failed: ' + JSON.stringify(calls.at(-1)));
  await settle();
  EXA.dxExFolderDel({dataset: {name: 'Empréstimos'}});
  expect(await dialog({}) === undefined && calls.at(-1)[0] === 'removeFolder', 'delete folder failed');
  await settle();
  expect(real.realState.expFolders.every(f => f.name !== 'Empréstimos') && real.realState.explorations.every(e => e.folderId === null), 'the explorations of the deleted folder did not move to the root');
}
// Share: the item permissions dialog with kind exploration.
{
  EXA.dxExShare({dataset: {id: 'e1'}});
  expect(S.ui.overlay?.kind === 'exploration' && S.ui.overlay?.id === 'e1', 'share did not open the permissions dialog: ' + JSON.stringify(S.ui.overlay && {kind: S.ui.overlay.kind, id: S.ui.overlay.id}));
  S.ui.overlay = null;
}
// Search around: the menu asks the server with the whole set and the pivot opens the other type restricted to connected objects.
{
  page({t: 'Fotografia'});
  EXA.dxMenu({dataset: {value: 'around'}});
  await settle();
  const [kind, typeRef, ids] = calls.at(-1);
  expect(kind === 'around' && typeRef.id === 'Fotografia' && ids.length === 2, 'search around did not send the set: ' + JSON.stringify(calls.at(-1)));
  const html = page({t: 'Fotografia'});
  expect(html.includes('data-a="dxExPivot"') && html.includes('Unidades') && !disabled(html, 'dxExPivot'), 'the search around menu does not list the linked type');
  EXA.dxExPivot({dataset: {link: 'Fotografia.unidade', dir: 'outgoing'}});
  expect(JSON.stringify(xs('Unidade').base?.ids) === JSON.stringify(['Unidade:U1', 'Unidade:U2']), 'the pivot did not restrict the linked type');
  const target = page({t: 'Unidade'});
  expect(target.includes('Corumbataí') && target.includes('Jaguari'), 'the linked objects are not shown');
  DX.ui.menu = null;
}
if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
console.log('explorer saved probe: ok');
process.exit(0);
