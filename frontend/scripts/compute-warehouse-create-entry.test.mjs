// Entry check (B7, DAT-248): New › More › SQL warehouse arrives with create=1 and the address rewrite that follows the list read
// must keep it, so the creation form opens; the three New › More links go to routes that read their own create parameter.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const realInterval = globalThis.setInterval;
globalThis.setInterval = (...args) => { const id = realInterval(...args); id?.unref?.(); return id; };
await import('./loader/register.mjs');
(await import('./loader/dom-stub.mjs')).installDom({hash: '#/compute?tab=sql-warehouses&create=1'});
const {warehouseUrlParams} = await import('../src/actions/compute-warehouses.js');

const state = (over = {}) => ({query: '', owned: false, creator: '', size: '', statusFilter: '', sort: 'name', direction: 'ascending', page: {index: 1}, ...over});

test('the address rewrite keeps create=1 only when it was requested', () => {
  assert.equal(warehouseUrlParams(state(), '1').get('create'), '1');
  assert.equal(warehouseUrlParams(state(), '').has('create'), false);
  assert.equal(warehouseUrlParams(state(), undefined).has('create'), false);
  assert.equal(warehouseUrlParams(state({query: 'x', owned: true}), '1').toString(), 'tab=sql-warehouses&q=x&owned=1&create=1');
});

test('New › More entries point to routes that consume their own create parameter', () => {
  const layer = readFileSync(new URL('../src/overlays/layer.js', import.meta.url), 'utf8');
  const links = Object.fromEntries([...layer.matchAll(/\['(\w+)','(#\/[^']+)'\]/g)].map(m => [m[1], m[2]]));
  assert.equal(links.sqlWarehouse, '#/compute?tab=sql-warehouses&create=1');
  assert.equal(links.vectorSearch, '#/compute?tab=ai-search&create=1');
  assert.equal(links.servingEndpoint, '#/ai-gateway?create=model');
  const wh = readFileSync(new URL('../src/actions/compute-warehouses.js', import.meta.url), 'utf8');
  assert.match(wh, /takeCreateParam\(\)\)\{void openForm/);
  assert.match(readFileSync(new URL('../src/actions/compute.js', import.meta.url), 'utf8'), /params\.create==='1'\)\{S\.ui\.params=.*computeAuxCreateEndpoint/s);
  assert.match(readFileSync(new URL('../src/actions/ai-gateway-live.js', import.meta.url), 'utf8'), /\['model','provider','external'\]\.includes\(params\.create\)/);
});
