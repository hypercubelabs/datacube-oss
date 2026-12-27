// DAT-248: title of the tab by rota/objeto, default new query name and Datacube Database limit line.
import test from 'node:test';
import assert from 'node:assert/strict';

await import('./loader/register.mjs');
(await import('./loader/dom-stub.mjs')).installDom({hash: '#/lakebase'});
const {pageTitleText, setPageObject, resetPageObject, currentPageObject} = await import('../src/core/page-title.js');
const {defaultQueryName, renameFirstFree} = await import('../src/core/default-names.js');
const {connectionChart} = await import('../src/components/lakebase-chart.js');

test('title: section, object and without repeating the section', () => {
  assert.equal(pageTitleText('catalog', 'Datacube', null), 'Catalog · Datacube');
  assert.equal(pageTitleText('sql-editor', 'Datacube', null), 'SQL Editor · Datacube');
  assert.equal(pageTitleText('catalog', 'Datacube', 'pedidos'), 'pedidos · Datacube');
  assert.equal(pageTitleText('catalog', 'Datacube', 'Catalog'), 'Catalog · Datacube');
  assert.equal(pageTitleText('desconhecida', 'Datacube', null), 'Datacube');
  setPageObject('  pedidos  '); assert.equal(currentPageObject(), 'pedidos');
  resetPageObject(); assert.equal(currentPageObject(), null);
});

test('New query default name and repeat name tie', async () => {
  const d = new Date(2026, 10, 5, 6, 10, 43);
  assert.equal(defaultQueryName(d), 'New query 2026-11-05 06:10');
  assert.equal(defaultQueryName(d, true), 'New query 2026-11-05 06:10:43');
  const tried = [];
  const got = await renameFirstFree(async n => { tried.push(n); if (tried.length < 2) throw new Error('conflict'); return n; }, ['a', 'b']);
  assert.equal(got, 'b');
  assert.equal(await renameFirstFree(async () => { throw new Error('x'); }, ['a']), null);
});

test('Datacube Database limit: appears on the scale, stands at the top if it is huge and is not invented', () => {
  const sample = (m, n, limit) => ({observedAt: `2026-11-02T12:0${m}:00Z`, total: n, active: n, idle: 0, idleInTransaction: 0, unclassified: 0, databaseLimit: limit});
  const html = limit => connectionChart({window: 'hour', items: [sample(0, 1, limit), sample(1, 4, limit)]}, {emptyText: 'vazio'});
  const near = html(8);
  assert.match(near, /lb-ch-limit"/); assert.match(near, /Limit: 8/);
  const big = html(100);
  assert.match(big, /Limit: 100/); assert.match(big, /y1="12" x2="[^"]+"|y1="12"/);
  const none = html(null);
  assert.doesNotMatch(none, /lb-ch-limit"/); assert.match(none, /not set/);
});
