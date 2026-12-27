import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { dat100World, cells, A, B } from './dat100-world.ts';
import type { Dat100World } from './dat100-world.ts';
let w: Dat100World;
before(async () => { w = await dat100World(); });
after(async () => w?.close());
test('exports ipynb, source and HTML escaped; no reading or outside workspace/tenant refusal', async () => {
  const doc = await w.notebook(), url = `/v1/notebooks/${doc.ref.id}/export`;
  const ipynb = await w.call('GET', `${url}?format=ipynb`);
  assert.equal(ipynb.statusCode, 200, ipynb.body);
  assert.equal(ipynb.json().nbformat, 4);
  assert.equal(ipynb.json().cells[0].source, cells[0]!.source);
  assert.equal(ipynb.json().cells[2].source, '%%sql\nSELECT 1');
  assert.deepEqual(ipynb.json().cells[1].outputs, []);
  assert.equal(ipynb.json().cells[1].execution_count, null);
  assert.match(String(ipynb.headers['content-disposition']), /attachment; filename=".*\.ipynb"/);
  const source = await w.call('GET', `${url}?format=source`);
  assert.equal(source.statusCode, 200); assert.match(source.body, /# MAGIC %sql/); assert.match(source.body, /print\("olá"\)/);
  const html = await w.call('GET', `${url}?format=html`);
  assert.equal(html.statusCode, 200); assert.ok(!html.body.includes('<script>')); assert.ok(html.body.includes('&lt;script&gt;'));
  assert.equal(html.headers['cache-control'], 'no-store');
  for (const format of ['source', 'ipynb', 'html']) {
    assert.equal((await w.call('GET', `${url}?format=${format}`, undefined, 'bob')).statusCode, 404);
    assert.equal((await w.call('GET', `${url}?format=${format}`, undefined, 'ana', {}, A, 'ws-2')).statusCode, 404);
    assert.equal((await w.call('GET', `${url}?format=${format}`, undefined, 'ana', {}, B)).statusCode, 404);
  }
  assert.equal((await w.call('GET', `${url}?format=dbc`)).statusCode, 200);
  assert.equal((await w.call('GET', `${url}?format=ipynb`, undefined, null)).statusCode, 401);
});
