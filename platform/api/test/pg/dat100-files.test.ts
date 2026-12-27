import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { A, B, WS, dat100World } from './dat100-world.ts';
import type { Dat100World } from './dat100-world.ts';
let w: Dat100World;
before(async () => { w = await dat100World(); });
after(async () => w?.close());
test('versioned file: create, edit with CAS, 412 and refuse; tree, search and trash', async () => {
  const r = await w.call('POST', '/v1/files', { name: 'Exemplo.py', parentId: w.home, content: 'print(1)' }, 'ana', {'idempotency-key':'file-content-receipt'});
  assert.equal(r.statusCode, 201, r.body);
  assert.equal((await w.call('POST','/v1/files',{name:'Exemplo.py',parentId:w.home,content:'outro'},'ana',{'idempotency-key':'file-content-receipt'})).statusCode,409);
  const doc = r.json(), url = `/v1/files/${doc.ref.id}`;
  assert.equal(doc.language, 'python');
  const saved = await w.call('PUT', url, { content: 'print(2)' }, 'ana', { 'if-match': r.headers.etag as string });
  assert.equal(saved.statusCode, 200, saved.body);
  assert.equal((await w.call('GET', url)).json().content, 'print(2)');
  assert.equal((await w.call('PUT', url, { content: 'perdido' }, 'ana', { 'if-match': r.headers.etag as string })).statusCode, 412);
  assert.equal((await w.call('GET', url, undefined, 'bob')).statusCode, 404);
  const history = url + '/versions';
  const page = await w.call('GET', history + '?limit=1');
  assert.equal(page.statusCode, 200, page.body);
  assert.equal(page.headers['cache-control'], 'no-store');
  assert.equal(page.json().nextBefore, 2);
  const { createdAt } = page.json().items[0];
  assert.equal(new Date(createdAt).toISOString(), createdAt);
  assert.deepEqual(page.json().items, [{ revision: 2, createdAt, createdBy: 'ana' }]);
  const earlier = (await w.call('GET', history + '?before=2')).json();
  assert.deepEqual(earlier.items.map((v: { revision: number }) => v.revision), [1]);
  assert.equal(earlier.nextBefore, null);
  assert.deepEqual((await w.call('GET', history + '?before=1')).json(), { items: [], nextBefore: null });
  assert.deepEqual((await w.call('GET', history + '/1')).json(), { ...earlier.items[0], content: 'print(1)' });
  assert.equal((await w.call('GET', history + '/3')).statusCode, 404);
  assert.equal((await w.call('GET', history + '/2147483648')).statusCode, 400);
  assert.equal((await w.call('GET', history + '?limit=101')).statusCode, 400);
  for (const path of [history, history + '/1']) {
    assert.equal((await w.call('GET', path, undefined, 'bob')).statusCode, 404);
    assert.equal((await w.call('GET', path, undefined, 'ana', {}, B)).statusCode, 404);
    assert.equal((await w.call('GET', path, undefined, 'ana', {}, A, 'ws-2')).statusCode, 404);
  }
  const list = await w.call('GET', `/v1/folders/${w.home}/items`);
  assert.ok(list.json().items.some((i: any) => i.ref.id === doc.ref.id));
  const search = await w.call('GET', '/v1/search?q=Exemplo&types=file&mode=prefix');
  assert.equal(search.statusCode, 200, search.body); assert.equal(search.json().items.length, 1);
  const permission = await w.call('GET', `/v1/permissions/file/${doc.ref.id}`);
  assert.equal(permission.statusCode, 200, permission.body);
  // Rename changes the revision of the file, but does not create another content save.
  const renamed = await w.call('PATCH', `/v1/assets/${doc.ref.id}`, { name: 'Revisao.py' }, 'ana', { 'if-match': saved.headers.etag as string });
  assert.equal(renamed.statusCode, 200, renamed.body);
  const current = (await w.call('GET', url)).json();
  assert.equal(current.revision, 3);
  assert.equal((await w.call('GET', history)).json().items[0].revision, 2);
  assert.equal((await w.call('GET', history + '/3')).statusCode, 404);

  const comments = url + '/comment-threads';
  const anchor = { cellId: 'primary', version: current.revision };
  const input = { text: 'Revisar a saída', anchor };
  const key = { 'idempotency-key': 'file-comment-receipt' };
  assert.equal((await w.call('POST', comments, { text: input.text })).statusCode, 400);
  assert.equal((await w.call('POST', comments, { ...input, anchor: { ...anchor, cellId: 'other' } })).statusCode, 400);
  assert.equal((await w.call('POST', comments, { ...input, anchor: { ...anchor, version: 2 } })).statusCode, 409);
  assert.equal((await w.call('POST', comments, input, 'bob')).statusCode, 404);
  const posted = await w.call('POST', comments, input, 'ana', key);
  assert.equal(posted.statusCode, 201, posted.body);
  const thread = posted.json(), item = comments + '/' + thread.id;
  assert.equal(thread.kind, 'file');
  assert.deepEqual(thread.anchor, anchor);
  assert.equal(thread.comments[0].text, input.text);
  assert.deepEqual((await w.call('POST', comments, input, 'ana', key)).json(), thread);
  assert.deepEqual((await w.call('GET', comments)).json().items, [thread]);
  for (const path of [comments, item]) {
    assert.equal((await w.call('GET', path, undefined, 'bob')).statusCode, 404);
    assert.equal((await w.call('GET', path, undefined, 'ana', {}, B)).statusCode, 404);
    assert.equal((await w.call('GET', path, undefined, 'ana', {}, A, 'ws-2')).statusCode, 404);
  }
  assert.equal((await w.call('POST', item + '/comments', { text: 'OK' }, 'bob')).statusCode, 404);
  assert.equal((await w.call('POST', item + '/comments', { text: 'OK' })).json().comments.length, 2);
  assert.equal((await w.call('POST', item + ':resolve')).json().state, 'resolved');
  assert.equal((await w.call('POST', item + ':reopen')).json().state, 'open');
  const first = item + '/comments/' + thread.comments[0].id;
  assert.equal((await w.call('PATCH', first, { text: 'Ajustado' })).json().comments[0].text, 'Ajustado');
  assert.equal((await w.call('DELETE', first)).json().comments[0].text, null);
  assert.equal((await w.call('POST', comments, input, 'ana', key)).json().comments[0].text, null);

  const trash = await w.call('POST', `/v1/assets/${doc.ref.id}/trash`);
  assert.equal(trash.statusCode, 200, trash.body);
  assert.equal((await w.call('GET', url)).statusCode, 404);
  assert.equal((await w.call('GET', history)).statusCode, 404);
  assert.equal((await w.call('GET', history + '/1')).statusCode, 404);
  assert.equal((await w.call('GET', comments)).statusCode, 404);
  assert.equal((await w.call('GET', item)).statusCode, 404);
  assert.equal((await w.call('POST', comments, input, 'ana', key)).statusCode, 404);
  assert.equal((await w.call('POST', item + '/comments', { text: 'Inacessível' })).statusCode, 404);
  assert.equal((await w.call('POST', `/v1/trash/${doc.ref.id}/restore`)).statusCode, 200);
  assert.equal((await w.call('GET', url)).json().content, 'print(2)');
  const versions = await w.db.admin.query('SELECT content FROM fundacao.file_versions ORDER BY revision');
  assert.deepEqual(versions.rows.map(r => r.content), ['print(1)', 'print(2)']);
});

test('metadata without content recording do not enable history or comments', async () => {
  const created = await w.call('POST', '/v1/assets', {
    name: 'Metadados.md', kind: 'file', classification: 'internal',
    parent: { tenantId: A, workspaceId: WS, kind: 'folder', id: w.home, version: 'current' },
  });
  assert.equal(created.statusCode, 201, created.body);
  const asset = created.json(), url = `/v1/files/${asset.ref.id}`;
  for (const path of ['', '/versions', '/versions?before=1', '/versions/1', '/comment-threads']) {
    assert.equal((await w.call('GET', url + path)).statusCode, 404, path);
  }
  const input = { text: 'Sem texto salvo', anchor: { cellId: 'primary', version: asset.revision } };
  assert.equal((await w.call('POST', url + '/comment-threads', input)).statusCode, 404);
});
