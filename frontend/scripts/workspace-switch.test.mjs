// DAT-248 (slice 4): top workspace selector. With a workspace menu looks like it was; with two, the server list appears and choose
// another asks POST /auth/workspace, clears the tab and recharges. The client never decides the range.
import test from 'node:test';
import assert from 'node:assert/strict';
import {installDom} from './loader/dom-stub.mjs';
installDom({hash: '#/home'});
const base = new URL('../src/', import.meta.url).href;
const {sessionInfo} = await import(base + 'core/session-info.js');
const {otherWorkspacesHtml, enhanceWorkspaceMenu, createWorkspaceSwitch, filterWorkspaceRows} = await import(base + 'shell/workspace-switcher.js');
const principal = {workspaceId: 'default', subjectId: 's', tenantId: 't', groups: []};
const A = {workspaceId: 'default', name: 'Teste Workspace'}, B = {workspaceId: 'ws-vendas', name: 'Vendas <b>'};
const fakeRoot = () => {
  const row = {attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }};
  const current = {html: '', insertAdjacentHTML(_where, html) { this.html += html; }, querySelector: () => row};
  return {row, current, querySelector: sel => sel === '.shell-ws-current' ? current : sel === '.shell-ws-others' ? (current.html ? {} : null) : null};
};

test('one workspace: the selector gets like today, no new lines', () => {
  sessionInfo.set({email: 'a@b.c', principal, workspaces: [A], logout() {}});
  assert.equal(otherWorkspacesHtml(sessionInfo.workspaces(), 'default'), '');
  const root = fakeRoot(); enhanceWorkspaceMenu(root);
  assert.equal(root.current.html, ''); assert.equal(root.row.attrs['aria-current'], undefined);
});

test('two worksspaces: list only the others, escape name, mark the current one and do not duplicate', () => {
  sessionInfo.set({email: 'a@b.c', principal, workspaces: [A, B], logout() {}});
  const html = otherWorkspacesHtml(sessionInfo.workspaces(), 'default');
  assert.equal((html.match(/data-a="switchWorkspace"/g) || []).length, 1);
  assert.match(html, /data-value="ws-vendas"/); assert.doesNotMatch(html, /Teste Workspace/); assert.doesNotMatch(html, /<b>/);
  assert.match(html, /<button role="menuitem"/); // native button: Tab, Enter and Space work; the menu already browses arrows
  const root = fakeRoot(); enhanceWorkspaceMenu(root); enhanceWorkspaceMenu(root);
  assert.equal(root.row.attrs['aria-current'], 'true'); assert.equal((root.current.html.match(/switchWorkspace/g) || []).length, 1);
});

test('exchange requests POST /auth/workspace, clears the tab and reloads; server failure does not reload', async () => {
  const calls = [], store = new Map([['k', 'v']]);
  let reloads = 0;
  const storage = () => ({clear: () => store.clear()});
  const ok = createWorkspaceSwitch({post: async (path, body) => { calls.push([path, body]); }, storage, reload: () => { reloads++; }});
  await ok('ws-vendas');
  assert.deepEqual(calls, [['/auth/workspace', {workspaceId: 'ws-vendas'}]]); assert.equal(store.size, 0); assert.equal(reloads, 1);
  store.set('k', 'v');
  const refused = createWorkspaceSwitch({post: async () => { throw Object.assign(new Error('forbidden'), {status: 403}); }, storage, reload: () => { reloads++; }});
  await assert.rejects(refused('ws-x')); assert.equal(store.size, 1); assert.equal(reloads, 1);
  await assert.rejects(ok('')); assert.equal(calls.length, 1);
});

test('sessionInfo.switchWorkspace calls the server exchange delivered by session opening', async () => {
  const seen = [];
  sessionInfo.set({email: 'a@b.c', principal, workspaces: [A, B], logout() {}, switchWorkspace: async id => { seen.push(id); }});
  await sessionInfo.switchWorkspace('ws-vendas'); assert.deepEqual(seen, ['ws-vendas']);
});

test('SHL-14: search filters lines by name or ID and warns when nothing matches', () => {
  const mk = text => ({textContent: text, hidden: false});
  const rows = [mk('Teste Workspace default'), mk('Vendas ws-vendas')];
  const empty = {hidden: true};
  const root = {querySelectorAll: sel => sel === '.shell-ws-row' ? rows : [], querySelector: sel => sel === '.shell-ws-empty' ? empty : null};
  assert.equal(filterWorkspaceRows(root, 'VEND'), 1); assert.deepEqual(rows.map(r => r.hidden), [true, false]); assert.equal(empty.hidden, true);
  assert.equal(filterWorkspaceRows(root, 'zzz'), 0); assert.equal(empty.hidden, false);
  assert.equal(filterWorkspaceRows(root, '  '), 2); assert.deepEqual(rows.map(r => r.hidden), [false, false]); assert.equal(empty.hidden, true);
});
