// DAT-174 T2: dedicated LISTEN listener: invocation warning, reconnect with backoff and "wake all" after reconnecting.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { invocationOf, startTessListener } from '../../src/tess-listener.ts';
import type { ListenClient } from '../../src/tess-listener.ts';

class FakeClient extends EventEmitter {
  queries: string[] = [];
  ended = false;
  failConnect: boolean;
  constructor(failConnect: boolean) { super(); this.failConnect = failConnect; }
  async connect(): Promise<void> { if (this.failConnect) throw new Error('recusada'); }
  async query(sql: string): Promise<void> { this.queries.push(sql); }
  async end(): Promise<void> { this.ended = true; }
  notify(payload: string): void { this.emit('notification', { channel: 'tess_invocation', payload }); }
}

const until = async (condition: () => boolean, ms = 3000): Promise<void> => {
  const limit = Date.now() + ms;
  while (!condition()) { if (Date.now() > limit) assert.fail('condição não atendida a tempo'); await new Promise(resolve => setTimeout(resolve, 5)); }
};

test('payload: the invocation id is the penultimate field', () => {
  assert.equal(invocationOf('t1:w1:inv-9:42'), 'inv-9');
  assert.equal(invocationOf('t:1:w:inv:7'), 'inv');
  assert.equal(invocationOf('lixo'), null);
  assert.equal(invocationOf(undefined), null);
});

test('warning wakes those who hear any invocation and only those who hear that invocation', async () => {
  const clients: FakeClient[] = [];
  const listener = startTessListener({ connectionString: 'x', createClient: () => { const c = new FakeClient(false); clients.push(c); return c as unknown as ListenClient; } });
  await listener.ready();
  assert.deepEqual(clients[0]!.queries, ['LISTEN tess_invocation']);
  let anyCount = 0, mine = 0, other = 0;
  listener.onAny(() => anyCount++);
  listener.onInvocation('inv-1', () => mine++);
  listener.onInvocation('inv-2', () => other++);
  clients[0]!.notify('t:w:inv-1:3');
  clients[0]!.notify('t:w:inv-1:3'); // duplicate: wake up again, and whoever reads in the table does not repeat frame
  assert.deepEqual([anyCount, mine, other], [2, 2, 0]);
  await listener.stop();
});

test('fall: reconnects with backoff, remakes LISTEN and wakes up all (lost warning is recovered by table)', async () => {
  const clients: FakeClient[] = [];
  let attempt = 0;
  const listener = startTessListener({
    connectionString: 'x', minBackoffMs: 10, maxBackoffMs: 40,
    // The second connection is refused: the backoff tries again until the third.
    createClient: () => { attempt++; const c = new FakeClient(attempt === 2); clients.push(c); return c as unknown as ListenClient; },
  });
  await listener.ready();
  let anyCount = 0, mine = 0;
  listener.onAny(() => anyCount++);
  listener.onInvocation('inv-1', () => mine++);
  clients[0]!.emit('error', new Error('connection has fallen'));
  assert.equal(listener.connected, false);
  await until(() => listener.connected);
  assert.equal(clients.length, 3);
  assert.equal(clients[0]!.ended, true);
  assert.deepEqual(clients[2]!.queries, ['LISTEN tess_invocation']);
  assert.deepEqual([anyCount, mine], [1, 1], 'wake up all once, reconnect');
  // The old client doesn't speak for the listener anymore.
  clients[0]!.notify('t:w:inv-1:9');
  assert.deepEqual([anyCount, mine], [1, 1]);
  clients[2]!.notify('t:w:inv-1:9');
  assert.deepEqual([anyCount, mine], [2, 2]);
  await listener.stop();
  assert.equal(clients[2]!.ended, true);
});

test('stop prevents reconnection and rejects those who wait', async () => {
  const clients: FakeClient[] = [];
  const listener = startTessListener({ connectionString: 'x', minBackoffMs: 5, createClient: () => { const c = new FakeClient(true); clients.push(c); return c as unknown as ListenClient; } });
  const waiting = listener.ready(2000);
  await until(() => clients.length >= 2);
  await listener.stop();
  await assert.rejects(waiting, /listener_stopped/);
  const count = clients.length;
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(clients.length, count);
});
