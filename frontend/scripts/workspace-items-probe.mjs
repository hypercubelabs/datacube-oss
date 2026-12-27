// Screen Test (Node with Minimum DOM) of Workspace items connected in DAT-248 (front WSP): Create › Visual data prep and
// MLflow experiment, Sort / More actions / Tree view of SQL Workspace panel Editor, favorite, tags and Share of listed types
// and the opening of the Workshop and Quiver apps. Rounded by workspace-bodies.test.mjs.
import {installDom} from './loader/dom-stub.mjs';
installDom({hash: '#/sql-editor'});
const base = new URL('../src/', import.meta.url).href;
const {S} = await import(base + 'core/store.js');
const {sessionInfo} = await import(base + 'core/session-info.js');
sessionInfo.set({email: 'a@b.co', principal: {workspaceId: 'w', subjectId: 's', tenantId: 't'}, logout() {}});
await import(base + 'product/boot.js');
await new Promise(resolve => setTimeout(resolve, 80));
const failures = [];
const expect = (ok, text) => { if (!ok) failures.push(text); };
const {createEntries, rowEntries} = await import(base + 'components/workspace-menus.js');
const W = await import(base + 'actions/workspace.js');
const {workspaceEditorPanel} = await import(base + 'components/workspace-tree.js');
const {workspaceOverlay} = await import(base + 'overlays/workspace.js');
const {workspaceDetails} = await import(base + 'components/workspace-details.js');

// Create: Visual data prep, MLflow experiment, Git folder e Bundle (DAT-248) ligados; Legacy Alert aposentado (E6-22).
const entries = Object.fromEntries(createEntries(true).filter(Boolean).map(e => [e.t, e]));
for (const type of ['Visual data prep', 'ML experiment', 'Folder', 'Notebook', 'Alert', 'Git folder', 'Bundle']) expect(entries[type] && !entries[type].off, `Create › ${type} should be connected`);
expect(!entries['Legacy Alert'], 'Create › Legacy Alert saiu (DAT-248 E6-22)');
expect(entries['ML experiment'].a === 'workspaceCreate' && entries['ML experiment'].v === 'MLflow experiment', 'ML experiment uses workspaceCreate with existing identifier');

// Opening: Workshop module and Quiver analysis have screen; panel continues on Dashboards.
const ref = id => ({tenantId: 't', workspaceId: 'w', kind: 'app', id, version: 'current'});
expect(W.hashOf({kind: 'app', appKind: 'operational', ref: ref('m1')}) === '#/workshop?mode=app&id=m1', 'Workshop module opens in Workshop');
expect(W.hashOf({kind: 'app', appKind: 'analysis', ref: ref('a1')}) === '#/quiver?open=a1', 'analysis opens in Quiver');
expect(W.hashOf({kind: 'app', appKind: 'dashboard', ref: ref('d1')}) === '#/dashboards?id=d1', 'painel abre em Dashboards');

// Favorite and Share for all types that Workspace lists; Tess Favorite Agent as genie_agent.
const row = (kind, extra = {}) => ({id: kind + '-1', ref: {id: kind + '-1'}, kind, name: kind, type: kind, owner: 'Ana', canEdit: true, ...extra});
for (const kind of ['folder', 'query', 'notebook', 'file', 'alert', 'pipeline', 'tess_agent']) {
  expect(W.favoritable(row(kind)), `${kind} favorite`);
  expect(W.shareable(row(kind)), `Share of ${kind}`);
}
for (const appKind of ['operational', 'analysis', 'dashboard']) { expect(W.favoritable(row('app', {appKind})), `${appKind} app favorite`); expect(W.shareable(row('app', {appKind})), `Share of ${appKind} app`); }
expect(W.favoriteKind(row('tess_agent')) === 'genie_agent', 'Tess Favorite agent with kind genie_agent');
expect(!W.favoritable(row('folder', {virtual: true})), 'non-favorite virtual line');
const menu = rowEntries(row('alert'), {favorite: false, favoriteOk: true, shareOk: true});
expect(!menu.find(e => e?.v === 'share').off && !menu.find(e => e?.v === 'favorite').off, 'alert menu with Share and bookmark connected');

// SQL Panel Editor: Sort, More actions and Tree view linked; order and mode change the list.
const u = W.workspaceState();
const folder = {id: 'home', ref: {id: 'home'}, kind: 'folder', type: 'Folder', name: 'Home', role: 'home', path: '/Users/a@b.co', parent: null, canCreate: true, canEdit: false};
const child = (id, kind, name, createdAt) => ({id, ref: {id}, kind, type: kind === 'folder' ? 'Folder' : 'Query', name, parent: 'home', createdAt, updatedAt: createdAt, canEdit: true, canCreate: kind === 'folder'});
const items = [child('q-b', 'query', 'beta', '2026-10-02T00:00:00Z'), child('q-a', 'query', 'alfa', '2026-10-01T00:00:00Z'), child('f-z', 'folder', 'zeta', '2026-09-01T00:00:00Z')];
Object.assign(u, {roots: {root: folder, home: folder}, panelFolder: 'home', panelStatus: 'ready'});
u.rows.set('home', folder); for (const item of items) u.rows.set(item.id, item);
u.children.home = {status: 'success', items};
const panel = () => workspaceEditorPanel({cls: 'p', attrs: '', close: '', resize: {key: 'x'}, handle: {key: 'x'}, collapsed: false, activeId: ''});
let html = panel();
expect(/data-menu="editorSort"/.test(html) && /data-menu="treeActions" data-id="home"/.test(html) && /data-menu="editorTreeView"/.test(html), 'Sort, More actions e Tree view abrem menus');
expect(!/Sort \(not available|More actions \(not available/.test(html), 'Sort and More actions are not turned off');
expect(html.indexOf('zeta') < html.indexOf('alfa') && html.indexOf('alfa') < html.indexOf('beta'), 'folders first, then by name');
const sortMenu = workspaceOverlay({type: 'editorSort', id: 'home'});
expect((sortMenu.match(/role="menuitemradio"/g) || []).length === 3 && /aria-checked="true" data-a="editorWsSort" data-value="name"/.test(sortMenu), 'Sort menu with marked Name');
const actions = W.W;
actions.editorWsSort({dataset: {value: 'createdAt'}});
html = panel();
expect(html.indexOf('beta') < html.indexOf('alfa'), 'Created at: youngest first');
const treeMenu = workspaceOverlay({type: 'editorTreeView', id: 'home'});
expect(/data-value="on"/.test(treeMenu) && /data-value="off"/.test(treeMenu), 'Tree view menu with ON and OFF');
actions.editorWsTreeView({dataset: {value: 'off'}});
html = panel();
expect(/data-a="editorWsOpen" data-id="f-z"/.test(html) && !/data-a="treeExpand" data-id="f-z"/.test(html), 'Tree view OFF: folder opens in the panel');
expect(/Tree view: OFF/.test(html), 'the Tree view: OFF button shows');
await actions.editorWsOpen({dataset: {id: 'f-z'}});
expect(u.panelFolder === 'f-z', 'open folder changes panel folder');

// Details: tags for file, alert, Tess Agent and query (without "Not available").
for (const kind of ['file', 'alert', 'tess_agent', 'query']) {
  const item = row(kind, {type: kind === 'query' ? 'Query' : 'File', revision: 2});
  u.rows.set(item.id, item); u.details = {id: item.id};
  const details = workspaceDetails();
  const tags = details.slice(details.indexOf('<h4>Tags</h4>'), details.indexOf('<h4>Lineage</h4>'));
  expect(tags && !/Not available in this installation yet/.test(tags), `${kind} tags without "Not available"`);
}
S.ui.overlay = null;
if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
console.log('workspace items ok');
process.exit(0);
