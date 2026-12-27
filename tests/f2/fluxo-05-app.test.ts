// F2-FLUXO-05 · step 5: minimum app (sorting file and panel), immutable published version, read only by the public API.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { Tools } from '../f1/support/world.ts';
import { ensure, idem, objectQuery, tokenOf } from './support/world.ts';
import type { FlowWorld } from './support/world.ts';

let t: Tools;
let w: FlowWorld;
before(async () => { t = Tools.open(); w = await ensure(t, 5); });
after(async () => { await t.close(); });

const read = (token: string, widget: string, version = 'published') =>
  t.api.post(`/v1/apps/${w.appId}/widgets/${widget}:read`, { token, body: { version, cursor: null, limit: 50, resultId: null, state: {} } });

test('F2-FLUXO-05 queue shows the 4 late orders to those who have permission, and the panel brings freshness', async () => {
  const carol = tokenOf(t, w, 'carol');
  const fila = await read(carol, 'fila');
  assert.equal(fila.status, 200, fila.raw);
  assert.equal(fila.body.items.length, 4);
  const frescor = await read(carol, 'frescor');
  assert.equal(frescor.status, 200, frescor.raw);
});

test('F2-FLUXO-05 the ana queue only brings what she sees (without the order value) and bob sees nothing', async () => {
  const ana = await read(tokenOf(t, w, 'ana'), 'fila');
  assert.equal(ana.status, 200, ana.raw);
  assert.ok(!JSON.stringify(ana.body).includes('amount'), 'the prohibited column does not appear');
  const bob = await read(tokenOf(t, w, 'bob'), 'fila');
  assert.ok(bob.status === 404 || (bob.status === 200 && bob.body.items.length === 0), `bob received ${bob.status}: ${bob.raw.slice(0, 200)}`);
});

test('F2-FLUXO-05 app posted does not change when editing the draft; widget pointing to internal table is refused without creating anything', async () => {
  const carol = tokenOf(t, w, 'carol');
  const before = await read(carol, 'fila');
  const draft = await t.api.get(`/v1/apps/${w.appId}`, { token: carol });
  assert.equal(draft.status, 200, draft.raw);
  const edited = await t.api.post(`/v1/apps/${w.appId}/draft`, { token: carol, body: { kind: 'operational', title: 'Outro título', widgets: [{ id: 'fila', title: 'Mudou', kind: 'object_list', query: objectQuery(w.tenantA, 'customer') }] }, headers: { 'if-match': draft.headers.etag!, ...idem('app-edit') } });
  assert.ok(edited.status < 300, edited.raw);
  assert.deepEqual((await read(carol, 'fila')).body.items, before.body.items, 'the published version remains the same');
  const count = async (): Promise<number> => (await t.api.get('/v1/apps', { token: carol })).body.items.length;
  const apps = await count();
  const internal = await t.api.post('/v1/apps', { token: carol, body: { kind: 'operational', title: 'Interno', widgets: [{ id: 'x', title: 'x', kind: 'object_list', query: { ...objectQuery(w.tenantA, 'order'), type: { tenantId: w.tenantA, workspaceId: 'ws-1', kind: 'table', id: 'fundacao.assets', version: 'current' } } }] }, headers: idem('app-interno') });
  assert.ok(internal.status >= 400 && internal.status < 500, `widget for internal table answered ${internal.status}`);
  assert.equal(await count(), apps);
});
