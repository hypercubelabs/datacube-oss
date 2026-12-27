// Screen proof (Node with minimum DOM) of the object page (DAT-248, front OBJ): customize the view of the type (baskets and widgets only in
// draft, publish for all), collect widget, restore the default view of the server, server's favorite, "Add to list..." on server lists and
// Comment Delete only for those who wrote or for those who manage the type. Rounded by object-view-bodies.test.mjs; exits with code different from zero in the first failure.
import {installDom} from './loader/dom-stub.mjs';
installDom({hash: '#/explorer'});
const base = new URL('../src/', import.meta.url).href;
const {S} = await import(base + 'core/store.js');
const {sessionInfo} = await import(base + 'core/session-info.js');
sessionInfo.set({email: 'ana@b.co', principal: {workspaceId: 'w', subjectId: 'ana', tenantId: 't'}, logout() {}});
await import(base + 'product/boot.js');
await new Promise(resolve => setTimeout(resolve, 80));
const failures = [];
const expect = (ok, text) => { if (!ok) failures.push(text); };
const real = await import(base + 'services/dx-real.js');
const routes = await import(base + 'pages/dx-routes.js');
const {DX} = await import(base + 'data/dx-lumina.js');
const ovs = await import(base + 'services/object-view-state.js');
const favs = await import(base + 'services/object-favorites.js');
const {favorites, D} = await import(base + 'services/dx-data.js');
const {A} = await import(base + 'actions/actions.js');
const ref = (kind, id, version = 'v1') => ({tenantId: 't', workspaceId: 'w', kind, id, version});
const prop = (name, displayName) => ({name, type: 'string', nullable: false, owner: 'source', displayName});
const type = {id: 'Fotografia', version: 'v2', ref: ref('object-type', 'Fotografia', 'v2'), identifier: 'numero', titleProperty: 'titulo', interfaces: [], objectCount: 1, relations: [], projection: {strategy: 'materialized', dataset: 'ds', watermark: null, snapshot: 's1'}, properties: [prop('numero', 'Número'), prop('titulo', 'Título')]};
real.setRealTypes([type]);
const record = {id: 'Fotografia:F1', state: 'fresh', revision: 1, properties: {numero: 'F1', titulo: 'Casa de máquinas'}};
real.setRealObjects('Fotografia', {rows: [record]});
const w = (id, kind, width = 12) => ({id, kind, width});
const standard = {typeVersion: type.ref, tabs: [{id: 'overview', name: 'Overview', widgets: [w('properties', 'properties'), w('links', 'links'), w('comments', 'comments'), w('source', 'source')]}]};
const published = {typeVersion: type.ref, tabs: [{id: 'photos', name: 'Photos', widgets: [w('p', 'properties', 6), w('s', 'source')]}, {id: 'notes', name: 'Notes', widgets: [w('c', 'comments')]}]};
ovs.objectViewApi.get = async () => ({revision: 2, canEdit: true, isDefault: false, layout: published, standard});
const comment = (id, author, text = 'Texto') => ({id, threadId: 'th1', authorSubjectId: author, text, createdAt: '2026-11-02T10:00:00Z', editedAt: null, deletedAt: null});
let moderate = false;
ovs.objectViewApi.comments = async () => ({items: [{id: 'th1', kind: 'object', resourceId: record.id, anchor: null, state: 'open', resolvedBy: null, resolvedAt: null, createdBy: 'bob', createdAt: '2026-11-02T10:00:00Z', comments: [comment('c1', 'bob'), comment('c2', 'ana')]}], nextCursor: null, counts: {open: 1, resolved: 0}, canModerate: moderate});
// Bookmarks: the guard server; here are the GET/PUT/DELETE /v1/favorites responses.
const calls = [], writes = [];
const saved = (id, name, objectIds, extra = {}) => ({id, kind: 'list', name, typeId: 'Fotografia', folderId: null, state: {q: '', mode: 'explore', filters: [], charts: [], base: null}, objectIds, ownerSubjectId: 'ana', owned: true, access: 'edit', revision: 4, createdAt: '2026-11-02T10:00:00Z', updatedAt: '2026-11-02T10:00:00Z', ...extra});
const lists = [saved('l1', 'To restore', ['Fotografia:F9']), saved('l2', 'Read only', ['Fotografia:F9'], {access: 'view', owned: false, ownerSubjectId: 'bob'}), saved('l3', 'Other type', ['Mapa:M1'], {typeId: 'Mapa'}), saved('l4', 'Already there', [record.id]), saved('l5', 'Changed elsewhere', [])];
let conflict = false;
let stored = [];
const answer = (status, body) => ({ok: status < 400, status, headers: {get: () => null}, json: async () => body});
const item = () => ({resource: {tenantId: 't', workspaceId: 'w', kind: 'object', id: record.id, version: 'current'}, kind: 'object', title: 'Casa de máquinas', name: 'Casa de máquinas', path: 'Fotografia', favorite: true, at: '2026-11-02T10:00:00Z'});
globalThis.fetch = async (path, options = {}) => {
  if (path === '/auth/state') return answer(200, {authenticated: false, setupRequired: false, recoveryRequired: false, csrfToken: 'c'.repeat(40)});
  calls.push(`${options.method || 'GET'} ${path}`);
  if (path.startsWith('/v1/favorites?')) return answer(200, {items: stored, nextCursor: null});
  if (path.startsWith('/v1/favorites/object/')) { if (options.method === 'PUT') { stored = [item()]; return answer(200, item()); } stored = []; return answer(204, null); }
  // Object Explorer (OBJ-06) lists: GET of the lists and folders, PUT with revision (If-Match) and POST of the new list.
  if (path.startsWith('/v1/object-explorations?')) return answer(200, {items: lists, nextCursor: null});
  if (path.startsWith('/v1/object-exploration-folders?')) return answer(200, {items: [], nextCursor: null});
  if (path.startsWith('/v1/object-explorations')) {
    const body = JSON.parse(options.body);
    writes.push({method: options.method, path, body, etag: options.headers['If-Match'] || null});
    if (options.method === 'POST') return answer(201, saved('l9', body.name, body.objectIds, {state: body.state, access: 'manage', revision: 1}));
    const old = lists.find(row => path.endsWith('/' + row.id));
    if (conflict) return answer(409, {code: 'revision_conflict', message: 'revision_conflict'});
    return answer(200, {...old, name: body.name, objectIds: body.objectIds, revision: old.revision + 1});
  }
  return answer(404, {code: 'not_found'});
};
await (await import(base + 'real/auth.js')).initializeAuth();
S.ui.route = 'object'; S.ui.params = {t: 'Fotografia', id: 'F1'};
ovs.beginObjectView(real.realState.types[0], record);
await ovs.loadObjectLayout();
await ovs.loadObjectComments();
const page = () => routes.dxPage('object');
const blocked = (html, name) => new RegExp(`disabled aria-disabled="true" title="[^"]*" data-(?:a|in)="${name}"`).test(html);
const button = (html, name) => new RegExp(`<button[^>]*data-a="${name}"[^>]*>`).exec(html)?.[0] || '';

// OBJ-05: The star waits for the server's bookmark list and then marks and unchecks for PUT/DELETE.
expect(/\bdisabled\b/.test(button(page(), 'dxObjFav')), 'star is enabled before the favorites arrive');
await favs.loadObjectFavorites();
expect(calls.includes('GET /v1/favorites?limit=100&kind=object'), 'favorites are not read from the server: ' + calls.join(', '));
let star = button(page(), 'dxObjFav');
expect(star && !/\bdisabled\b/.test(star) && star.includes('aria-pressed="false"') && star.includes(`data-id="${record.id}"`), 'star is not ready with the server id: ' + star);
await A.dxObjFav({dataset: {type: 'Fotografia', id: record.id}});
expect(calls.includes('PUT /v1/favorites/object/Fotografia%3AF1'), 'favorite is not saved on the server: ' + calls.join(', '));
expect(button(page(), 'dxObjFav').includes('aria-pressed="true"'), 'star does not show the favorite');
expect(favorites().length === 1 && favorites()[0].id === record.id && favorites()[0].title === 'Casa de máquinas', 'Lists › Favorites does not read the server favorites');
await A.dxObjFav({dataset: {type: 'Fotografia', id: record.id}});
expect(calls.includes('DELETE /v1/favorites/object/Fotografia%3AF1') && button(page(), 'dxObjFav').includes('aria-pressed="false"'), 'favorite is not removed on the server');

// OBJ-01: "Customize this view" and the edit bar are connected to those who can edit the type.
DX.ui.menu = 'ovmore';
let html = page();
expect(button(html, 'dxOvEdit') && !blocked(html, 'dxOvEdit') && !/\bdisabled\b/.test(button(html, 'dxOvEdit')), 'Customize this view is not available: ' + button(html, 'dxOvEdit'));
A.dxOvEdit();
html = page();
for (const name of ['dxOvTabAdd', 'dxOvWAdd', 'dxOvReset', 'dxOvTabMove', 'dxOvTabRename', 'dxOvTabDel', 'dxOvWMove', 'dxOvWEdit', 'dxOvWDel', 'dxOvWCollapse']) expect(html.includes(`data-a="${name}"`) && !blocked(html, name), name + ' is missing or blocked in the edit bar');
expect(!blocked(html, 'ovPublish') && !blocked(html, 'ovCancel'), 'publish or cancel is blocked');

// OBJ-02 and OBJ-03: Move and remove tabs and widgets change only the draft.
const view = ovs.objectView('Fotografia'), ids = list => list.map(row => row.id).join(',');
A.dxOvTabMove({dataset: {id: 'notes', dir: '-1'}});
expect(ids(view.draft.tabs) === 'notes,photos', 'tab did not move: ' + ids(view.draft.tabs));
A.dxOvWMove({dataset: {w: 's', dir: '-1'}});
expect(ids(view.draft.tabs[1].widgets) === 's,p', 'widget did not move: ' + ids(view.draft.tabs[1].widgets));
A.dxOvWDel({dataset: {w: 'p'}});
expect(DX.ui.dlg?.kind === 'confirm', 'remove widget does not ask for confirmation');
expect(!(await DX.ui.dlg.run()) && ids(view.draft.tabs[1].widgets) === 's', 'widget was not removed');
DX.ui.dlg = null;
A.dxOvTabDel({dataset: {id: 'notes'}});
expect(!(await DX.ui.dlg.run()) && ids(view.draft.tabs) === 'photos', 'tab was not removed: ' + ids(view.draft.tabs));
DX.ui.dlg = null;
A.dxOvTabDel({dataset: {id: 'photos'}});
expect(!DX.ui.dlg && view.draft.tabs.length === 1, 'the last tab can be removed');
expect(ids(view.data.layout.tabs) === 'photos,notes' && ids(view.data.layout.tabs[0].widgets) === 'p,s', 'the published view changed before publishing');

// OBJ-01: Restore default returns to the default view that the server sent, and Save & publish sends this view with the review read.
A.dxOvReset();
expect(!(await DX.ui.dlg.run()), 'restore default failed');
DX.ui.dlg = null;
expect(ids(view.draft.tabs) === 'overview' && ids(view.draft.tabs[0].widgets) === 'properties,links,comments,source', 'restore default is not the server standard view: ' + JSON.stringify(view.draft.tabs));
let sent = null;
ovs.objectViewApi.publish = async (id, body, revision) => { sent = {id, body, revision}; return {revision: 3, canEdit: true, isDefault: false, layout: body, standard}; };
await A.ovPublish();
expect(sent?.revision === 2 && JSON.stringify(sent.body.tabs) === JSON.stringify(standard.tabs), 'publish does not send the restored view with the read revision: ' + JSON.stringify(sent));
expect(!view.draft && view.data.revision === 3 && DX.ov.edit === false, 'the view does not leave edit mode after publishing');

// OBJ-04: Collect is screen status, by type and widget.
DX.objTab = 'overview';
const bodies = () => (page().match(/class="dx-wbody"/g) || []).length;
const open = bodies();
A.dxOvWCollapse({dataset: {w: 'source'}});
expect(DX.ov.collapsed['Fotografia/source'] === true && bodies() === open - 1, 'collapse does not hide the widget body');
expect(button(page(), 'dxOvWCollapse') && !blocked(page(), 'dxOvWCollapse'), 'collapse is blocked');
A.dxOvWCollapse({dataset: {w: 'source'}});
expect(bodies() === open, 'expand does not show the widget body again');

// OBJ-07: The Comments widget uses the comments from the server; Delete only in the comment itself, or in everyone for whom it manages the type.
html = page();
const deletes = () => (page().match(/data-a="ovCommentDelete"/g) || []).length;
expect(html.includes('data-a="ovCommentReply"') && html.includes('data-a="ovCommentResolve"') && html.includes('data-a="ovCommentsFilter"'), 'comments widget lacks reply, resolve or filter');
expect(deletes() === 1 && html.includes('data-comment="c2"') && !/data-a="ovCommentDelete" data-thread="th1" data-comment="c1"/.test(html), 'Delete is shown on a comment of another person');
moderate = true; await ovs.loadObjectComments();
expect(deletes() === 2, 'Delete is not shown to who manages the type');
// DAT-269: the demo widget (local comments, graph gear and internal tabs) came out; nothing on the page or in the handlers uses it.
for (const edit of [false, true]) { DX.ov.edit = edit; html = page(); expect(!/data-(?:a|in|submit)="dxOv(?:WGear|WTab|Cmt\w*|CommentPost)"/.test(html), 'the demo widget controls are still drawn: ' + (html.match(/dxOv(?:WGear|WTab|Cmt\w*|CommentPost)/g) || []).join(',')); }
DX.ov.edit = false;
expect(!Object.keys(A).some(name => /^dxOv(?:WGear|WTab|Cmt)/.test(name)), 'the demo widget handlers are still registered');

// OBJ-06: "Add to list..." (menus More and Lists) puts the object on a saved list of the same type as the person edits, or creates a new list with it.
DX.ui.dlg = null;
for (const menu of ['ovmore', 'lists']) { DX.ui.menu = menu; html = page(); expect(button(html, 'dxOvAddToList') && !blocked(html, 'dxOvAddToList') && !/\bdisabled\b/.test(button(html, 'dxOvAddToList')), `Add to list is not available in the ${menu} menu`); }
await A.dxOvAddToList();
expect(calls.includes('GET /v1/object-explorations?limit=100'), 'the lists are not read from the server: ' + calls.join(', '));
let dialog = DX.ui.dlg;
const choices = () => dialog.fields(dialog.vals)[0].options.map(([id]) => id).join(',');
expect(dialog?.kind === 'form' && choices() === 'l1,l4,l5,__new', 'Add to list does not offer only the editable lists of this type: ' + (dialog && choices()));
expect(!(await dialog.run({list: 'l1', name: ''})), 'adding to a list failed');
let write = writes.at(-1);
expect(write?.method === 'PUT' && write.path === '/v1/object-explorations/l1' && write.etag === '"4"' && JSON.stringify(write.body.objectIds) === JSON.stringify(['Fotografia:F9', record.id]) && write.body.kind === 'list' && write.body.typeId === 'Fotografia', 'the list is not saved with the object and the read revision: ' + JSON.stringify(write));
expect(real.realState.explorations.find(row => row.id === 'l1')?.revision === 5, 'the list on screen is not the server answer');
const count = writes.length;
expect(!(await dialog.run({list: 'l4', name: ''})) && writes.length === count, 'an object already in the list is sent again');
expect(typeof (await dialog.run({list: '__new', name: '   '})) === 'string' && writes.length === count, 'a new list without a name is sent');
expect(!(await dialog.run({list: '__new', name: 'Pending review'})), 'creating a list failed');
write = writes.at(-1);
expect(write?.method === 'POST' && write.path === '/v1/object-explorations' && write.body.name === 'Pending review' && JSON.stringify(write.body.objectIds) === JSON.stringify([record.id]) && write.body.kind === 'list', 'the new list is not created with this object: ' + JSON.stringify(write));
expect(real.realState.explorations[0]?.id === 'l9' && D().explorations.some(row => row.id === 'l9' && row.kind === 'List'), 'the new list is not shown in Lists');
conflict = true;
const reads = calls.filter(call => call.startsWith('GET /v1/object-explorations?')).length;
expect(typeof (await dialog.run({list: 'l5', name: ''})) === 'string' && writes.at(-1).path === '/v1/object-explorations/l5', 'a revision conflict is not reported');
await new Promise(resolve => setTimeout(resolve, 20));
expect(calls.filter(call => call.startsWith('GET /v1/object-explorations?')).length === reads + 1, 'the lists are not read again after a conflict');
DX.ui.dlg = null;

if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
console.log('object view probe ok');
process.exit(0);
