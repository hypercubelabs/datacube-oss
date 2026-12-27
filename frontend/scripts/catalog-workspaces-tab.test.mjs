// DAT-248 (6a): Workspaces tab in the catalog. The server says who edits (`editable`); without it the tab is read-only. The list for "Assign
// to workspaces" comes from the account record (GET /v1/account/workspaces) and, when the server refuses (403), from the person's workspaces.
import {phrase} from '../src/core/i18n.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {workspacesTab} from '../src/components/catalog-workspaces.js';

const object = {id: 'shared', type: 'Catalog', metadataWritable: true};
const data = {mode: 'isolated', workspaces: [{id: 'ws-a', name: 'Main', access: 'read_write'}, {id: 'ws-b', name: 'Sales', access: 'read_only'}], etag: '"3"'};

test('Workspaces tab: who edits sees active controls; the others see the tab only for reading, with the reason', () => {
  const editable = workspacesTab(object, {catalog: 'shared', status: 'ready', data: {...data, editable: true}, selected: ['ws-b']});
  assert.ok(editable.includes('All workspaces have access'));
  assert.ok(/data-in="catalogWorkspacesAll" {2}>/.test(editable), 'checkbox ativa');
  assert.ok(/data-a="catalogWorkspaceAssign" >/.test(editable), 'Assign ativo');
  assert.ok(/data-a="catalogWorkspaceLevel" >/.test(editable), 'Manage Access Level active with selection');
  assert.ok(/data-a="catalogWorkspaceRevoke" >/.test(editable));
  assert.ok(!editable.includes('catalog-workspaces-readonly'));
  for (const [name, access] of [['Main', 'Read &amp; Write'], ['Sales', 'Read Only']]) assert.ok(editable.includes(`<td>${name}</td>`) && editable.includes(`<td>${access}</td>`), name);

  const readOnly = workspacesTab(object, {catalog: 'shared', status: 'ready', data: {...data, editable: false}, selected: ['ws-b']});
  assert.ok(readOnly.includes('data-testid="catalog-workspaces-readonly"'));
  assert.ok(readOnly.includes('Only the catalog owner, a metastore admin or someone with MANAGE on the catalog can change workspace access.'));
  assert.ok(/data-in="catalogWorkspacesAll" {2}disabled>/.test(readOnly), 'checkbox desativada');
  for (const action of ['catalogWorkspaceAssign', 'catalogWorkspaceLevel', 'catalogWorkspaceRevoke']) assert.ok(new RegExp(`data-a="${action}" disabled>`).test(readOnly), action);
  assert.ok(/data-in="catalogWorkspaceSelect" data-id="ws-a"[^>]*disabled>/.test(readOnly), 'selection disabled');
  assert.ok(readOnly.includes('<td>Sales</td>') && readOnly.includes('<td>Read Only</td>'), 'list remains visible');
  // Ancient server without field: tab follows as before (PUT still refuses who cannot).
  assert.ok(/data-a="catalogWorkspaceAssign" >/.test(workspacesTab(object, {catalog: 'shared', status: 'ready', data, selected: []})));
});

async function metaApi({account, status = 0}) {
  const calls = [];
  const context = vm.createContext({console, Promise, Error, Array, Object, String});
  const deps = {
    '../real/api.js': {segment: v => encodeURIComponent(v), change: async () => ({body: {}}), request: async path => { calls.push(path); if (path !== '/v1/account/workspaces') throw new Error('off'); if (status) throw Object.assign(new Error('refused'), {status}); return {body: {items: account}}; }},
    './tess-api.js': {tessApi: {}},
    '../core/i18n.js': {phrase},
  };
  const cache = new Map();
  const load = async name => {
    if (cache.has(name)) return cache.get(name);
    const synthetic = deps[name];
    const module = synthetic ? new vm.SyntheticModule(Object.keys(synthetic), function() { for (const [k, v] of Object.entries(synthetic)) this.setExport(k, v); }, {context})
      : new vm.SourceTextModule(await readFile(new URL(name, import.meta.url), 'utf8'), {context, importModuleDynamically: spec => load(spec)});
    cache.set(name, module); await module.link(spec => load(spec)); if (module.status !== 'evaluated') await module.evaluate(); return module;
  };
  const subject = new vm.SourceTextModule(await readFile(new URL('../src/services/catalog-meta-api.js', import.meta.url), 'utf8'), {context, importModuleDynamically: spec => load(spec)});
  await subject.link(spec => load(spec)); await subject.evaluate();
  return {workspacesApi: subject.namespace.workspacesApi, calls};
}
const mine = () => [{id: 'ws-b', name: 'Sales'}];
// Objects created in the context of vm have another Object: compares by JSON.
const plain = value => JSON.parse(JSON.stringify(value));

test('Assign to workspaces: the list comes from the account record (active only, registration name)', async () => {
  const {workspacesApi, calls} = await metaApi({account: [{workspaceId: 'ws-a', name: 'Main', state: 'active'}, {workspaceId: 'ws-b', name: 'Sales', state: 'active'}, {workspaceId: 'ws-c', name: 'Gone', state: 'deleting'}, {workspaceId: 'ws-d', state: 'active'}]});
  assert.deepEqual(plain(await workspacesApi.directory(mine)), [{id: 'ws-a', name: 'Main'}, {id: 'ws-b', name: 'Sales'}, {id: 'ws-d', name: 'ws-d'}]);
  assert.deepEqual(plain(calls), ['/v1/account/workspaces']);
});

test('Assign to workspaces: no right to account list (403) is worth the person\'s workspaces; another error goes up', async () => {
  const refused = await metaApi({account: [], status: 403});
  assert.deepEqual(plain(await refused.workspacesApi.directory(mine)), [{id: 'ws-b', name: 'Sales'}]);
  const broken = await metaApi({account: [], status: 500});
  await assert.rejects(() => broken.workspacesApi.directory(mine), /refused/);
});
