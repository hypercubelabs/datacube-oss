import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { dat100World } from './dat100-world.ts';
import type { Dat100World } from './dat100-world.ts';
let w: Dat100World;
before(async () => { w = await dat100World(); });
after(async () => w?.close());
test('feedback: attachment and contact are under the same RLS; format and limit rejected', async () => {
  const screenshot = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/MsAAAAASUVORK5CYII=';
  const sent = await w.call('POST', '/v1/feedback', { page: '/workspace', text: 'Contato e imagem', mayContact: true, screenshot });
  assert.equal(sent.statusCode, 201, sent.body);
  assert.equal(sent.json().screenshot, screenshot);
  const list = await w.call('GET', '/v1/feedback', undefined, 'admin');
  assert.equal(list.json().items[0].mayContact, true); assert.equal(list.json().items[0].screenshot, screenshot);
  assert.equal((await w.call('GET', '/v1/feedback', undefined, 'bob')).statusCode, 403);
  for (const bad of ['data:image/png;base64,YWJj', 'data:image/svg+xml;base64,PHN2Zz4=', 'data:image/png;base64,' + Buffer.alloc(2097153).toString('base64')]) {
    assert.equal((await w.call('POST', '/v1/feedback', { page: '/workspace', text: 'Inválido', screenshot: bad })).statusCode, 400);
  }
  assert.equal((await w.call('GET', '/v1/feedback', undefined, 'admin', {}, 'dat100-b')).json().items.length, 0);
});
