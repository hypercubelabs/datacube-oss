// Object Explorer in a type with more objects than the screen loads: the search goes to the server and "no one" only appears when nothing is left out.
import test from 'node:test';
import assert from 'node:assert/strict';
const {setRealTypes, setRealObjects, setRealFound} = await import('../src/services/dx-real.js');
const {foundRequest, setStatus, ensureFound, foundFor} = await import('../src/services/explorer-found.js');
const {exploreRows} = await import('../src/services/dx-explore.js');

const ref = {tenantId: 't', workspaceId: 'w', kind: 'object-type', id: 'Foto', version: 'v1'};
const column = (name, type = 'string') => ({name, type, nullable: true, column: {name, type, nullable: true}, owner: 'source', source: name});
const type = {id: 'Foto', version: 'v1', ref, identifier: 'id', interfaces: [], interfaceImplementations: [], properties: [column('id'), column('titulo'), column('ano', 'integer')], relations: [], projection: null, timeSeries: [],
  displayName: 'Foto', pluralName: 'Fotos', description: '', icon: 'cube', color: '#000000', groups: [], aliases: [], contact: '', titleProperty: 'titulo', objectCount: 260000, raw: {}};
const object = n => ({id: `Foto:${n}`, revision: 1, state: 'fresh', ref: {}, properties: {id: String(n), titulo: `Fotografia ${n}`, ano: 1900 + n % 100}});
const state = (patch = {}) => ({q: '', filters: [], charts: [], base: null, sel: [], ...patch});
const load = (nextCursor, objectCount = 260000) => { setRealTypes([{...type, objectCount}]); setRealObjects('Foto', {rows: [], status: 'loading'}); setRealObjects('Foto', {rows: [1, 2, 3].map(object), nextCursor}); };

test('the server request never leaves out an object that the screen would accept', () => {
  assert.deepEqual(foundRequest(type, state({q: ' 234567 '})), {q: '234567'});
  assert.deepEqual(foundRequest(type, state({filters: [{prop: 'titulo', op: 'is', value: 'X'}, {prop: 'ano', op: '>', value: '1950'}]})).filters.map(f => f.operator), ['eq', 'gt']);
  // "containers" of the server sets capitals: it goes as text search.
  assert.deepEqual(foundRequest(type, state({filters: [{prop: 'titulo', op: 'contains', value: 'USINA'}]})), {q: 'USINA'});
  assert.equal(foundRequest(type, state({filters: [{prop: 'titulo', op: 'is not', value: 'X'}]})), null);
});

test('partial type: while the server looks for no "no"; the object outside the loaded snippet appears', () => {
  load('mais');
  const st = state({q: '234567'});
  assert.equal(setStatus('Foto', st), 'searching');
  setRealFound('Foto', {key: JSON.stringify({q: '234567'}), rows: [object(234567)], nextCursor: null, status: 'ready'});
  assert.equal(setStatus('Foto', st), 'complete');
  assert.deepEqual(exploreRows('Foto', st).map(r => r.__oid), ['Foto:234567']);
  // Another search does not reuse the result, and without searching the screen says it shows only one part.
  assert.equal(foundFor('Foto', state({q: 'outra'})), null);
  assert.equal(setStatus('Foto', state()), 'more');
  // Whole type on screen: nothing goes to the server.
  load(null, 3);
  assert.equal(setStatus('Foto', st), 'complete');
  assert.equal(exploreRows('Foto', st).length, 0);
  // The server counts more than it sent (key exchange in progress): the sum of the screen is from a part.
  load(null);
  assert.equal(setStatus('Foto', state()), 'more');
});

test('search follows the server pages and the new leaves the previous one', async () => {
  load('mais');
  const asked = [], original = globalThis.fetch;
  globalThis.fetch = async url => {
    const params = new URL(url, 'http://x').searchParams, cursor = params.get('cursor');
    asked.push([params.get('q'), cursor]);
    const items = (cursor ? [5] : [4]).map(n => ({object: {tenantId: 't', workspaceId: 'w', objectId: `Foto:${n}`, typeId: 'Foto', revision: 1}, properties: {id: {type: 'string', value: String(n)}, titulo: {type: 'string', value: `barragem ${n}`}}, state: 'fresh', policyVersion: 'v1'}));
    return new Response(JSON.stringify({items, nextCursor: cursor ? null : 'p2', revision: 'r'}), {status: 200, headers: {'content-type': 'application/json'}});
  };
  try {
    void ensureFound('Foto', state({q: 'barr'}), () => {});
    await ensureFound('Foto', state({q: 'barragem'}), () => {});
  } finally { globalThis.fetch = original; }
  assert.deepEqual(asked, [['barragem', null], ['barragem', 'p2']]);
  assert.deepEqual(exploreRows('Foto', state({q: 'barragem'})).map(r => r.__oid), ['Foto:4', 'Foto:5']);
});

test('number track follows the language on screen and filter value continues with point', async () => {
  const {setLocale} = await import('../src/core/i18n.js');
  const {chartData, filterText} = await import('../src/services/dx-explore.js');
  const priced = {...type, id: 'Preco', ref: {...ref, id: 'Preco'}, properties: [column('id'), column('titulo'), column('preco', 'double')]};
  setRealTypes([priced]);
  setRealObjects('Preco', {rows: [120.5, 230.03, 1777.68].map((preco, n) => ({...object(n), id: `Preco:${n}`, properties: {id: String(n), titulo: `P${n}`, preco}})), nextCursor: null});
  const first = () => chartData('Preco', {prop: 'preco', metric: 'count'}, exploreRows('Preco', state())).groups[0];
  try {
    setLocale('en');
    assert.equal(first().label, '120.5 – 396.7');
    setLocale('pt-BR');
    const {label, filter} = first();
    assert.equal(label, '120,5 – 396,7');
    assert.match(filter.value, /^120\.5\|396\.69/);
    assert.equal(filterText(filter), '120,5 – 396,7');
    assert.equal(filterText({op: '>', value: '1950.5'}), '1950,5');
    assert.equal(filterText({op: 'is', value: '1950.5'}), '1950.5');
  } finally { setLocale('en'); }
});
