// The SQL Editor side panels (Catalog, Workspace) load their trees when they open. render() calls hydrateAuthoring(), so
// hydrateAuthoring must never start a load that renders again: that was an infinite loop that froze the tab.
// This test runs the real source of the loaders and of hydrateAuthoring against stubs and counts the renders.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const NL = String.fromCharCode(10);
// Normalized end of line: the file can have CRLF (actions/catalog.js already had) and the clipping looks for the key alone in a line.
const src = file => fs.readFileSync(new URL('../src/' + file, import.meta.url), 'utf8').replace(/\r\n/g, NL);
// A multi-line function ends with a closing brace alone on a line; hydrateAuthoring is written on one line.
const grab = (text, name) => {
  const start = text.indexOf('function ' + name + '(');
  assert.ok(start >= 0, name + ' not found');
  const from = text.lastIndexOf(NL, start) + 1;
  const stop = name === 'hydrateAuthoring' ? text.indexOf(NL, start) : text.indexOf(NL + '}' + NL, start) + 2;
  return text.slice(from, stop).replace(/^export /, '');
};

function sandbox() {
  const calls = {renders: 0};
  const state = {catalogs: [], children: Object.create(null), expanded: new Set(), status: 'idle', error: null};
  const ui = {route: 'editor', catalog: state, workspace: {real: true, rows: new Map(), children: {}, expanded: new Set(), roots: null}};
  const context = {
    S: {ui}, EU: {activeId: 'q1', splitId: null, leftPanel: 'catalog'}, calls, state,
    catalogApi: {listCatalogs: async () => [{id: 'workspace'}]},
    workspaceApi: {roots: async () => ({root: {id: 'root', kind: 'folder'}, home: {id: 'home', kind: 'folder'}})},
    authoring: {get: () => null}, sqlEditorEntry: {select: () => ({status: 'ready'})},
    remember: (u, row) => u.rows.set(row.id, row),
    workspaceState: () => ui.workspace,
    loadChildren: async (u, id) => { u.children[id] = {status: 'success', items: []}; },
    describe: error => String(error.message),
    toast: () => {},
  };
  vm.createContext(context);
  const hydrate = grab(src('actions/editor.js'), 'hydrateAuthoring').replace('async function hydrateAuthoring()', 'function hydrateAuthoring()');
  // render() as the app does it: draw, then hydrate the authoring screen (where the loop started)
  vm.runInContext([
    'let depth = 0;',
    'const C = {async expand(id) { state.expanded.add(id); state.children[id] = id === "workspace" ? [{id: "workspace.default"}] : []; render(); }};',
    'function render() { calls.renders++; if (++depth > 50) throw new Error("render recursion"); try { hydrateAuthoring(); } finally { depth--; } }',
    grab(src('actions/catalog.js'), 'ensureCatalogTree'),
    grab(src('actions/workspace.js'), 'ensureWorkspaceTree'),
    hydrate,
    'function loadEditorPanel() { if (S.ui.route !== "editor") return; if (EU.leftPanel === "catalog") void ensureCatalogTree(); if (EU.leftPanel === "workspace") void ensureWorkspaceTree(); }',
  ].join(NL), context);
  return context;
}
const settle = () => new Promise(resolve => setTimeout(resolve, 20));

test('hydrateAuthoring does not start panel loads', () => {
  const body = src('actions/editor.js').split('export async function hydrateAuthoring')[1].split(NL)[0];
  assert.ok(!/ensureCatalogTree|ensureWorkspaceTree/.test(body), 'hydrateAuthoring must not call the tree loaders (render calls it)');
});

test('opening the Catalog panel renders a bounded number of times', async () => {
  const c = sandbox();
  vm.runInContext('EU.leftPanel = "catalog"; render(); ensureCatalogTree();', c); // the click: panel set, render, then load
  await settle();
  assert.ok(c.calls.renders < 12, 'renders: ' + c.calls.renders);
  assert.equal(c.state.status, 'success', String(c.state.error));
});

test('opening the Workspace panel renders a bounded number of times', async () => {
  const c = sandbox();
  vm.runInContext('EU.leftPanel = "workspace"; render(); ensureWorkspaceTree();', c);
  await settle();
  assert.ok(c.calls.renders < 12, 'renders: ' + c.calls.renders);
});

test('entering the editor with a panel open loads once, outside render', async () => {
  const c = sandbox();
  vm.runInContext('loadEditorPanel();', c);
  await settle();
  assert.ok(c.calls.renders < 12, 'renders: ' + c.calls.renders);
});

test('deleting a remote editor tab moves the asset to server Trash', async () => {
  const source = src('actions/editor.js');
  const start = source.indexOf('async editorForm(form)');
  const stop = source.indexOf('async editorComment()', start);
  assert.ok(start >= 0 && stop > start);
  for (const [id, kind, target] of [
    ['nb-n1', 'notebook', 'n1'],
    ['file-f1', 'file', 'f1'],
    ['query-q1', 'query', 'query-q1'],
  ]) {
    const calls = [], overlay = {kind: 'trash', resourceId: id};
    const handler = vm.runInNewContext('({' + source.slice(start, stop) + '}).editorForm', {
      S: {ui: {overlay}}, authoring: {get: () => ({id})},
      FormData: class { *[Symbol.iterator]() {} },
      notebookRemote: {isRemote: () => kind === 'notebook'},
      fileRemote: {isRemote: () => kind === 'file'},
      editorRemote: {isRemote: () => kind === 'query', trash: async key => calls.push(['query', key])},
      workspaceApi: {trashItem: async key => calls.push(['asset', key])}, assetIdOf: key => key.slice(key.indexOf('-') + 1),
      resources: {trash: key => calls.push(['local', key]), forget: key => calls.push(['forget', key])},
      close() {}, E: {editorFinishClose() {}}, renderOverlay() {},
    });
    await handler({});
    assert.equal(overlay.error, undefined);
    assert.deepEqual(calls, [[kind === 'query' ? 'query' : 'asset', target], ['local', id], ['forget', id]]);
  }
});
