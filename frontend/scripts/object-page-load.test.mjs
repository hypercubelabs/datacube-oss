// The screen of an object actually loads, with the simulated server: a name forgotten in the loader only appears when it runs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {installDom} from './loader/dom-stub.mjs';

test('the object page opens by key, and the type list says it is partial as objects arrive', async () => {
  installDom({hash: '#/object/item/7'});
  const {S} = await import('../src/core/store.js');
  const {ontologyApi} = await import('../src/services/ontology-api.js');
  const {loadObjectPage} = await import('../src/actions/ontology.js');
  const real = await import('../src/services/dx-real.js');
  const {setStatus} = await import('../src/services/explorer-found.js');
  const ref = {tenantId: 't', workspaceId: 'w', kind: 'object-type', id: 'item', version: 'v1'};
  const type = {id: 'item', version: 'v1', ref, identifier: 'number', interfaces: [], interfaceImplementations: [], relations: [], timeSeries: [], objectCount: 20, projection: {dataset: 'd', watermark: '2026-12-24T00:00:00Z'},
    properties: [{name: 'number', type: 'integer'}, {name: 'code', type: 'string'}]};
  const record = {id: 'item:7', typeId: 'item', revision: 1, ref: {objectId: 'item:7', typeId: 'item', revision: 1}, state: 'active', properties: {number: '7', code: 'A'}};
  ontologyApi.groups = async () => ({items: [], nextCursor: null});
  const asked = [];
  ontologyApi.types = async () => { await new Promise(done => setTimeout(done, 5)); asked.push('types ready'); return {items: [type], nextCursor: null}; };
  ontologyApi.object = async id => { assert.equal(id, 'item:7'); asked.push('object'); return record; };
  ontologyApi.relations = async id => { assert.equal(id, 'item:7'); asked.push('links'); return {items: [], nextCursor: null}; };
  Object.assign(S.ui, {route: 'object', params: {t: 'item', id: '7'}});
  await loadObjectPage();
  assert.equal(real.realObjects('item').error, null);
  assert.equal(real.realObjects('item').status, 'ready');
  assert.deepEqual(asked, ['object', 'links', 'types ready'], 'object and connections come out only once without waiting for the types (DAT-364)');
  assert.ok(real.realState.relationsByObject['item:7'], 'links are in the object id');

  // The rest still arrives: sum and graph only talk about what has arrived, and the screen needs to say this.
  real.setRealObjects('item', {rows: [record], nextCursor: 'more'});
  real.trackObjectSet('item', new Promise(() => {}));
  assert.equal(setStatus('item', {q: '', filters: []}), 'more');
  const {pageExplorer} = await import('../src/pages/object-explorer.js');
  Object.assign(S.ui, {route: 'explorer', params: {t: 'item'}});
  assert.match(pageExplorer(), /Based on the first 1 objects/);
});
